#pragma once

#include <algorithm>
#include <cassert>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <new>
#include <type_traits>
#include "ScanMemo.h"

namespace vsfm {
// A line crosses successive subrows at a fixed, already quantized
// slope. Retain the first sample and the step, count the crossings
// at row boundaries, then write them into contiguous buckets. The
// normal linked lists are still available if the contour fragments.
class ScanRuns
{
    struct Run
    {
        int64_t x, dx;
        int first, endFlag;
        int end() const { return endFlag>>1; }
        int flag() const { return endFlag&1; }
    };
    enum : size_t { MaxLines=8192, MaxSamples=262144 };
    std::unique_ptr<Run[]> lines;
    size_t lineCap=0, count=0, total=0;
    int height=0;
    const void* owner=nullptr;

    // The original edge allocation is idle when every line was saved.
    // Start an array of integers in that storage without aliasing the
    // two fields of an Edge. Restore the Edge array before reuse.
    template<class Edge>
    class Samples
    {
        static_assert(std::is_trivial<Edge>::value && sizeof(Edge)>=sizeof(int) &&
                      alignof(Edge)>=alignof(int), "edge storage");
        Edge*& edges;
        void* storage;
        size_t capacity;
    public:
        int* values;
        Samples(Edge*& block, size_t cap, size_t n)
            : edges(block), storage(block), capacity(cap)
        {
            assert(block && cap>n);
            values=::new(storage) int[n];
        }
        Samples(const Samples&)=delete;
        Samples& operator=(const Samples&)=delete;
        ~Samples() { edges=::new(storage) Edge[capacity]; }
    };

    bool grow()
    {
        if(lineCap>=MaxLines) return false;
        const size_t cap=lineCap ? lineCap*2 : 128;
        try
        {
            std::unique_ptr<Run[]> fresh(new Run[cap]);
            if(count) std::copy_n(lines.get(),count,fresh.get());
            lines.swap(fresh);
            lineCap=cap;
            return true;
        }
        catch(const std::bad_alloc&) { return false; }
#ifdef _MFC_VER
        catch(CMemoryException* e) { e->Delete(); return false; }
#endif
    }

    // The caller still enforces the edge work limit and reserves the
    // original edge storage as it goes. No allocation is needed here.
    template<class Edge>
    void replay(Edge* out, size_t* heads)
    {
        std::fill_n(heads,height,size_t(0));
        size_t next=1;
        for(size_t i=0; i<count; ++i)
        {
            const Run& s=lines[i];
            int64_t x=s.x;
            for(int y=s.first; y<s.end(); ++y)
            {
                out[next].posandflag=int(x>>16)*2+s.flag();
                out[next].next=int(heads[y]);
                heads[y]=next++;
                x+=s.dx;
            }
        }
        owner=nullptr;
    }

public:
    // One scratch area per worker. Another rasterizer on the same
    // thread uses the linked path if this area is already in use.
    class Scope
    {
        ScanRuns* scan=nullptr;
    public:
        Scope(ScanRuns& pool, const void* rasterizer, size_t points, int rows)
        {
            if(pool.owner || rows<128 || rows>65536 || points<9 || points>8192) return;
            pool.owner=rasterizer;
            pool.height=rows;
            pool.count=pool.total=0;
            scan=&pool;
        }
        Scope(const Scope&)=delete;
        Scope& operator=(const Scope&)=delete;
        ~Scope()
        {
            if(!scan) return;
            scan->owner=nullptr;
            // Retain at most 96 KiB of lines per worker.
            if(scan->lineCap>4096) {scan->lines.reset();scan->lineCap=0;}
        }
    };

    template<class Edge>
    bool Add(const void* token, Edge* out, size_t* heads, int first, int stop,
             int flag, int64_t x, int64_t dx)
    {
        if(!owner || owner!=token) return false;
        if(first<0 || stop>height || stop<=first || unsigned(flag)>1 ||
           total+size_t(stop-first)>MaxSamples || (count==lineCap && !grow()))
        {
            replay(out,heads);
            return false;
        }
        lines[count++]={x+32768,dx,first,stop*2+flag};
        total+=size_t(stop-first);
        // Deltas in unsigned words add modulo 2^N. The prefix sum is
        // always in [0, MaxSamples]. Omit the closing event at height.
        ++heads[first];
        if(stop<height) --heads[stop];
        return true;
    }

    template<class Edge,class Buffer>
    bool Draw(const void* token, Edge*& out, size_t capacity, size_t* heads, Buffer& dst, int way)
    {
        if(!owner || owner!=token) return false;
        if(total<1024 || total<4*count || !dst.empty() || dst.capacity()<total/2)
        {
            replay(out,heads);
            return false;
        }
        Samples<Edge> space(out,capacity,total);
        int* values=space.values;
        for(size_t y=0, active=0, offset=0; y<size_t(height); ++y)
        {
            active+=heads[y];
            heads[y]=offset;
            offset+=active;
        }
        for(size_t i=0; i<count; ++i)
        {
            const Run& s=lines[i];
            int64_t x=s.x;
            const int end=s.end(), flag=s.flag();
            const int64_t dx=s.dx;
            for(int y=s.first; y<end; ++y)
            {
                values[heads[y]++]=int(x>>16)*2+flag;
                x+=dx;
            }
        }

        size_t start=0;
        for(int y=0; y<height; ++y)
        {
            int* p=values+start;
            const size_t n=heads[y]-start;
            start=heads[y];
            if(n<2) continue;
            const uint64_t row=(uint64_t(y)<<32)+0x4000000040000000ull;
            auto emit=[&](size_t a,size_t b) { if(b>a) dst.emplace_back(row+a,row+b); };
#ifndef VSFM_DISABLE_SCAN_PAIR
            if(n==2)
            {
                ScanPair(p[0],p[1],way,emit);
                continue;
            }
#endif
            SortEdges(p,n);
#if !defined(VSFM_DISABLE_SCAN_PAIR) && !defined(VSFM_DISABLE_SCAN_PREFIX)
            ScanSpans<true>(p,p+n,way,emit);
#else
            ScanSpans<false>(p,p+n,way,emit);
#endif
        }
        assert(start==total);
        owner=nullptr;
        return true;
    }
};
}
