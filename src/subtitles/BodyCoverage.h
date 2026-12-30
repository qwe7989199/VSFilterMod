#pragma once
#include <algorithm>
#include <cstdint>
#include <cstring>
#ifdef VMOD_SIMDE
#include "../libass-vmod/platform/Simd.h"
#else
#include <emmintrin.h>
#endif
#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

namespace vsfm {
namespace body_detail {
// Deltas for 16 body samples, not eight body/outline pairs. Preserve
// modulo-byte accumulation and the rounding in ResolveCoverage.
inline __m128i resolve(__m128i delta, __m128i& carry)
{
    delta = _mm_add_epi8(delta, _mm_slli_si128(delta, 1));
    delta = _mm_add_epi8(delta, _mm_slli_si128(delta, 2));
    delta = _mm_add_epi8(delta, _mm_slli_si128(delta, 4));
    delta = _mm_add_epi8(delta, _mm_slli_si128(delta, 8));
    const __m128i sum = _mm_add_epi8(delta, carry);
#ifdef __wasm_simd128__
    carry = wasm_i8x16_shuffle(sum,sum,15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,15);
#else
    carry = _mm_shuffle_epi32(_mm_shufflehi_epi16(_mm_unpackhi_epi8(sum, sum), 255), 255);
#endif
    const __m128i twice = _mm_add_epi8(sum, sum);
    return _mm_add_epi8(_mm_add_epi8(twice, twice), _mm_cmpgt_epi8(sum, _mm_set1_epi8(32)));
}

inline void row(unsigned char* dst, const unsigned char* delta, int x, int end)
{
    const __m128i zero = _mm_setzero_si128();
    __m128i carry = zero;
    for(; x + 16 <= end; x += 16)
    {
        const auto* p = (const __m128i*)(delta + x);
        const __m128i v = resolve(_mm_loadu_si128(p), carry);
        auto* out = (__m128i*)(dst + 2*x);
        _mm_storeu_si128(out, _mm_unpacklo_epi8(v, zero));
        _mm_storeu_si128(out+1, _mm_unpackhi_epi8(v, zero));
    }
    if(x + 8 <= end)
    {
        const __m128i v = resolve(_mm_loadl_epi64((const __m128i*)(delta + x)), carry);
        _mm_storeu_si128((__m128i*)(dst + 2*x), _mm_unpacklo_epi8(v, zero));
        x += 8;
    }
    unsigned char v = (unsigned char)_mm_cvtsi128_si32(carry);
    for(; x < end; ++x)
    {
        v += delta[x];
        dst[2*x] = (unsigned char)((v * 255 + 32) >> 6);
        dst[2*x+1] = 0;
    }
}
}

// Only one accumulated plane. Resolve it while the differences are hot
// and write a complete pair once. Both deltas of an aligned right edge
// fit in the scratch row even when the endpoint is exactly 8*w.
template<class Buffer>
inline bool BodyCoverage(unsigned char* pixels, int w, int h, int* from, int* to,
                         const Buffer& spans, unsigned xsub, unsigned ysub)
{
    constexpr int Limit = 8192;
    if(w < 1 || w > Limit || h < 1 || !pixels || !from || !to ||
       size_t(w) > SIZE_MAX / 2 / size_t(h)) return false;
    alignas(16) unsigned char delta[Limit + 16];
    const unsigned dx = xsub - 0x40000000u, dy = ysub - 0x40000000u;
    auto it = spans.begin();
    const auto last = spans.end();
    for(int y = 0; y < h; ++y)
    {
        unsigned char* dst = pixels + size_t(y) * w * 2;
        int lo = w, hi = 0;
        std::memset(delta, 0, size_t(w) + 2);
        while(it != last && (uint32_t(it->first >> 32) + dy) / 8 == unsigned(y))
        {
            const unsigned a = uint32_t(it->first) + dx, b = uint32_t(it->second) + dx;
            ++it;
            if(a >= b) continue;
            if(b > 8u * w) return false;
            const unsigned x = a >> 3, z = b >> 3;
            delta[x] += 8 - (a & 7);
            delta[x+1] += a & 7;
            delta[z] -= 8 - (b & 7);
            delta[z+1] -= b & 7;
            lo = (std::min)(lo, int(x));
            hi = (std::max)(hi, int((b+7) >> 3));
        }
        from[y] = lo;
        to[y] = hi;
        if(lo) std::memset(dst, 0, 2 * size_t(lo));
        if(lo >= hi) continue;
        body_detail::row(dst, delta, lo, hi);
        if(hi < w) std::memset(dst + 2*hi, 0, 2 * size_t(w-hi));
    }
    return it == last;
}
}
