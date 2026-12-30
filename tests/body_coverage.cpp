// cl /nologo /O2 /EHsc /std:c++17 tests\body_coverage.cpp
#include "../src/subtitles/BodyCoverage.h"
#include "../src/subtitles/SpanCoverage.h"
#include <cstdio>
#include <cstdlib>
#include <random>
#include <utility>
#include <vector>

using Buffer = std::vector<std::pair<uint64_t,uint64_t>>;
int main()
{
    std::mt19937 rng(237358);
    unsigned long long checked = 0;
    constexpr uint32_t origin = 0x40000000;
    constexpr int pad = 37;
    for(int trial = 0; trial < 4800; ++trial)
    {
        const int w = trial < 819 ? 8192 - trial%71 : (trial%137)+1;
        const int h = 1 + int(rng()%11);
        const unsigned dx = rng()%128, dy = rng()%128;
        const size_t size = 2 * size_t(w) * h;
        Buffer spans;
        for(int y=0; y<8*h; ++y)
        {
            const uint64_t base = uint64_t(origin + y - dy)<<32;
            if(rng()%10 == 0) continue;
            const int limit = 8*w;
            for(int at=0; at<limit;)
            {
                const int a = (std::min)(limit-1, at + int(rng()%(w>=256?121:13)));
                const int b = trial%5==0 ? limit : (std::min)(limit,a+1+int(rng()%(w>=256?733:35)));
                spans.emplace_back(base|(origin+a-dx), base|(origin+b-dx));
                at = b;
            }
        }
        std::vector<unsigned char> got(size+2*pad,0xad), want(got);
        std::fill_n(want.data()+pad,size,0);
        std::vector<int> lo(h+1,-1), hi(h+1,-1), from(lo), to(hi);
        std::fill_n(lo.data(),h,w);
        std::fill_n(hi.data(),h,0);
        vsfm::AccumulatePlane(want.data()+pad,w,lo.data(),hi.data(),spans,dx,dy);
        for(int y=0; y<h; ++y)
            vsfm::ResolveCoverage(want.data()+pad+2*size_t(w)*y,lo[y],hi[y],w);
        if(!vsfm::BodyCoverage(got.data()+pad,w,h,from.data(),to.data(),spans,dx,dy) ||
           got!=want || lo!=from || hi!=to)
        {
            std::fprintf(stderr,"trial %d at %d x %d\n", trial,w,h);
            return 1;
        }
        checked+=size/2;
    }
    unsigned char data[64] = {};
    int lo,hi;
    Buffer bad{{uint64_t(origin)<<32|origin,uint64_t(origin)<<32|(origin+257)}};
    if(vsfm::BodyCoverage(data,32,1,&lo,&hi,bad,0,0)) return 2;
    if(vsfm::BodyCoverage(data,8193,1,&lo,&hi,bad,0,0)) return 3;
    bad[0].first += uint64_t(16)<<32;
    if(vsfm::BodyCoverage(data,32,1,&lo,&hi,bad,0,0)) return 4;
    std::printf("4800 masks, %llu pairs, row bounds and both guards matched, 3 rejected\n",checked);
}
