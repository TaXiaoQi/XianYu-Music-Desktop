/*
 * XianYu Music — Apple ALAC 编码器 C ABI shim。
 *
 * Apple 官方 ALAC 编码器（github.com/macosforge/alac，Apache-2.0）本体是 C++
 * 类 API（ALACEncoder::Encode）。本 shim 将其封装成扁平 C ABI，供 Rust 侧
 * （airplay/alac.rs）FFI 绑定，避免 Rust 直接依赖 C++ 名称修饰。
 *
 * 固定参数：44100Hz / 2 声道 / 16bit / 每帧 352 采样（RAOP v1 约定）。
 */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <new>

#include "ALACEncoder.h"
#include "ALACAudioTypes.h"

#define XY_ALAC_FRAME_LENGTH 352
#define XY_ALAC_CHANNELS 2
#define XY_ALAC_SAMPLE_RATE 44100.0
/* InitializeEncoder 按 mFormatFlags 判位深：1=16bit、2=20bit、3=24bit、4=32bit */
#define XY_ALAC_FORMAT_FLAGS_16BIT 1

/* 构建 PCM 交织 16bit 的 AudioFormatDescription。
 * 注意 mBytesPerPacket 语义 = 每个采样帧的字节数（Encode 以它算帧数）。 */
static AudioFormatDescription xy_pcm_format(int32_t num_samples_per_channel) {
    AudioFormatDescription fmt;
    memset(&fmt, 0, sizeof(fmt));
    fmt.mSampleRate = XY_ALAC_SAMPLE_RATE;
    fmt.mFormatID = kALACFormatLinearPCM;
    fmt.mFormatFlags = XY_ALAC_FORMAT_FLAGS_16BIT;
    fmt.mBytesPerPacket = XY_ALAC_CHANNELS * 2; /* 4 字节 / 采样帧 */
    fmt.mFramesPerPacket = (uint32_t)num_samples_per_channel;
    fmt.mBytesPerFrame = XY_ALAC_CHANNELS * 2;
    fmt.mChannelsPerFrame = XY_ALAC_CHANNELS;
    fmt.mBitsPerChannel = 16;
    return fmt;
}

extern "C" {

/*
 * 新建并初始化编码器（44100/2ch/16bit/帧长 352）。
 * 返回 0 成功；负值失败（handle 置空）。
 */
int32_t xy_alac_encoder_new(void **handle) {
    if (handle == NULL) return -1;
    *handle = NULL;

    ALACEncoder *enc = new (std::nothrow) ALACEncoder();
    if (enc == NULL) return -2;

    enc->SetFrameSize(XY_ALAC_FRAME_LENGTH);
    AudioFormatDescription fmt = xy_pcm_format(XY_ALAC_FRAME_LENGTH);
    if (enc->InitializeEncoder(fmt) != 0) {
        delete enc;
        return -3;
    }

    *handle = enc;
    return 0;
}

/*
 * 编码一帧 PCM：samples 为交织 i16（num_samples_per_channel 个采样帧 × 2 声道）。
 * 输出写入 out（容量 out_capacity），返回实际字节数；失败返回负值。
 *
 * 输出即 Apple 编码器的自然 ALAC 帧（含合法帧头），RAOP 接收端
 * （AirPort Express / shairport 系）按帧头正常解析。
 */
int32_t xy_alac_encode(void *handle,
                       const int16_t *samples,
                       int32_t num_samples_per_channel,
                       uint8_t *out,
                       int32_t out_capacity) {
    ALACEncoder *enc = (ALACEncoder *)handle;
    if (enc == NULL || samples == NULL || out == NULL) return -1;
    if (num_samples_per_channel <= 0 || out_capacity <= 0) return -2;

    /* Encode() 约定：numFrames = *ioNumBytes / inFormat.mBytesPerPacket，
     * 输出大小经 *ioNumBytes 回传。 */
    int32_t io_num_bytes = num_samples_per_channel * XY_ALAC_CHANNELS * 2;

    AudioFormatDescription in = xy_pcm_format(num_samples_per_channel);
    AudioFormatDescription outfmt = in;

    int32_t status = enc->Encode(in, outfmt,
                                 (unsigned char *)(uintptr_t)samples,
                                 out,
                                 &io_num_bytes);
    if (status != 0) return -3;
    return io_num_bytes;
}

/* 释放编码器（可安全传 NULL）。 */
void xy_alac_encoder_free(void *handle) {
    if (handle == NULL) return;
    delete (ALACEncoder *)handle;
}

/* AG 参数初始化：Apple 源中定义于 codec/ag_dec.c（编码/解码共用），
 * 纯编码器链接面缺这两个符号，在此补齐（实现原样照搬）。 */
#include "aglib.h"

void set_standard_ag_params(AGParamRecPtr params, uint32_t fullwidth, uint32_t sectorwidth)
{
    set_ag_params(params, MB0, PB0, KB0, fullwidth, sectorwidth, MAX_RUN_DEFAULT);
}

void set_ag_params(AGParamRecPtr params, uint32_t m, uint32_t p, uint32_t k, uint32_t f, uint32_t s, uint32_t maxrun)
{
    params->mb = params->mb0 = m;
    params->pb = p;
    params->kb = k;
    params->wb = (1u << params->kb) - 1;
    params->qb = QB - params->pb;
    params->fw = f;
    params->sw = s;
    params->maxrun = maxrun;
}

} /* extern "C" */
