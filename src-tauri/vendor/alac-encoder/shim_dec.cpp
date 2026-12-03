/*
 * XianYu Music — Apple ALAC 解码器 C ABI shim（AirPlay 接收端）。
 *
 * Apple 官方 ALAC 解码器（codec/ALACDecoder.cpp，Apache-2.0）本体验 C++ 类 API。
 * 本 shim 封装成扁平 C ABI，供 Rust 侧（airplay/receiver/audio_rx.rs）FFI 绑定。
 *
 * 解码参数来自 iPhone ANNOUNCE SDP 的 fmtp（11 个数值 = ALACSpecificConfig 字段序），
 * 故解码器按 magic cookie（ALACSpecificConfig）初始化，帧长/声道/位深均可变。
 * 输出固定为交织 i16（RAOP v1 位深 16bit）。
 */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <new>

#include "ALACDecoder.h"
#include "ALACAudioTypes.h"
#include "ALACBitUtilities.h"
#include "aglib.h"

extern "C" {

/*
 * 新建解码器：参数即 SDP fmtp 的 ALACSpecificConfig 字段（顺序一致）。
 * 返回 0 成功；负值失败（handle 置空）。
 */
int32_t xy_alac_decoder_new(void **handle,
                            uint32_t frame_length,
                            uint8_t compatible_version,
                            uint8_t bit_depth,
                            uint8_t pb,
                            uint8_t mb,
                            uint8_t kb,
                            uint8_t channels,
                            uint16_t max_run,
                            uint32_t max_frame_bytes,
                            uint32_t avg_bit_rate,
                            uint32_t sample_rate) {
    if (handle == NULL) return -1;
    *handle = NULL;

    /* Magic cookie 按线上大端布局打包（Init 内部按目标端序自适配换字节），
     * 字段序 = ALACSpecificConfig：frameLength(4) compat(1) bitDepth(1)
     * pb(1) mb(1) kb(1) channels(1) maxRun(2) maxFrameBytes(4) avgBitRate(4)
     * sampleRate(4) = 24 字节。 */
    uint8_t cookie[24];
    memset(cookie, 0, sizeof(cookie));
    cookie[0] = (uint8_t)(frame_length >> 24);
    cookie[1] = (uint8_t)(frame_length >> 16);
    cookie[2] = (uint8_t)(frame_length >> 8);
    cookie[3] = (uint8_t)frame_length;
    cookie[4] = compatible_version;
    cookie[5] = bit_depth;
    cookie[6] = pb;
    cookie[7] = mb;
    cookie[8] = kb;
    cookie[9] = channels;
    cookie[10] = (uint8_t)(max_run >> 8);
    cookie[11] = (uint8_t)max_run;
    uint32_t fields[3] = { max_frame_bytes, avg_bit_rate, sample_rate };
    for (int i = 0; i < 3; i++) {
        cookie[12 + i * 4] = (uint8_t)(fields[i] >> 24);
        cookie[13 + i * 4] = (uint8_t)(fields[i] >> 16);
        cookie[14 + i * 4] = (uint8_t)(fields[i] >> 8);
        cookie[15 + i * 4] = (uint8_t)fields[i];
    }

    ALACDecoder *dec = new (std::nothrow) ALACDecoder();
    if (dec == NULL) return -2;
    if (dec->Init((void *)cookie, (uint32_t)sizeof(cookie)) != 0) {
        delete dec;
        return -3;
    }

    *handle = dec;
    return 0;
}

/*
 * 解码一帧 ALAC：input/input_len 为去掉 RTP 头与 4 字节封装头后的 ALAC 帧字节。
 * 输出交织 i16 写入 out（容量 out_capacity 个采样，须 >= frame_length*channels）。
 * 返回每声道采样帧数；失败返回负值。
 */
int32_t xy_alac_decode(void *handle,
                       const uint8_t *input,
                       int32_t input_len,
                       int16_t *out,
                       int32_t out_capacity) {
    ALACDecoder *dec = (ALACDecoder *)handle;
    if (dec == NULL || input == NULL || out == NULL) return -1;
    if (input_len <= 0 || out_capacity <= 0) return -2;

    uint32_t expected =
        (uint32_t)dec->mConfig.frameLength * (uint32_t)dec->mConfig.numChannels;
    if ((uint32_t)out_capacity < expected) return -3;

    BitBuffer bb;
    BitBufferInit(&bb, (uint8_t *)(uintptr_t)input, (uint32_t)input_len);
    uint32_t num_samples = 0;
    int32_t status = dec->Decode(&bb, (uint8_t *)out,
                                 dec->mConfig.frameLength,
                                 dec->mConfig.numChannels,
                                 &num_samples);
    if (status != 0) return -4;
    return (int32_t)num_samples;
}

/* 释放解码器（可安全传 NULL）。 */
void xy_alac_decoder_free(void *handle) {
    if (handle == NULL) return;
    delete (ALACDecoder *)handle;
}

} /* extern "C" */
