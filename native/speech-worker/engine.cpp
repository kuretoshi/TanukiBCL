// TanukiBCL bounded speech adapter. sherpa-onnx API header: Apache-2.0.
#include "c-api.h"
#include <algorithm>
#include <string>
#include <vector>
#include <memory>
#include <stdexcept>

struct Range { int start, end; };
class Engine {
    const SherpaOnnxOfflineRecognizer* asr = nullptr;
    const SherpaOnnxVoiceActivityDetector* vad = nullptr;
    std::string root, model, tokens, vad_model;
public:
    std::string text;
    explicit Engine(const char* path):root(path),model(root+"/sensevoice/model.int8.onnx"),tokens(root+"/sensevoice/tokens.txt"),vad_model(root+"/silero_vad.onnx") {}
    ~Engine() { if(asr) SherpaOnnxDestroyOfflineRecognizer(asr); if(vad) SherpaOnnxDestroyVoiceActivityDetector(vad); }
    void load_asr() {
        if(asr) return;
        SherpaOnnxOfflineRecognizerConfig c{};
        c.feat_config.sample_rate=16000; c.feat_config.feature_dim=80;
        c.model_config.sense_voice.model=model.c_str(); c.model_config.sense_voice.language="ja"; c.model_config.sense_voice.use_itn=0;
        c.model_config.tokens=tokens.c_str(); c.model_config.num_threads=1; c.model_config.provider="cpu";
        c.decoding_method="greedy_search"; c.max_active_paths=4;
        asr=SherpaOnnxCreateOfflineRecognizer(&c); if(!asr) throw std::runtime_error("SenseVoice model unavailable");
    }
    std::vector<Range> ranges(const float* pcm, int n) {
        if(!vad) {
            SherpaOnnxVadModelConfig c{}; c.sample_rate=16000;c.num_threads=1;c.provider="cpu";
            c.silero_vad.model=vad_model.c_str();c.silero_vad.threshold=.45f;c.silero_vad.min_silence_duration=.35f;c.silero_vad.min_speech_duration=.1f;c.silero_vad.window_size=512;c.silero_vad.max_speech_duration=10.f;
            vad=SherpaOnnxCreateVoiceActivityDetector(&c,12.f); if(!vad) throw std::runtime_error("Silero VAD unavailable");
        }
        SherpaOnnxVoiceActivityDetectorReset(vad);
        for(int i=0;i<n;i+=512) SherpaOnnxVoiceActivityDetectorAcceptWaveform(vad,pcm+i,std::min(512,n-i));
        SherpaOnnxVoiceActivityDetectorFlush(vad);
        std::vector<Range> out;
        while(!SherpaOnnxVoiceActivityDetectorEmpty(vad)) {
            auto segment=SherpaOnnxVoiceActivityDetectorFront(vad);
            int start=static_cast<int>(std::max<int64_t>(0,segment->start-3200)),end=static_cast<int>(std::min<int64_t>(n,segment->start+segment->n+2400));
            if(end>start) {
                if(!out.empty() && out.back().end>=start) out.back().end=std::max(out.back().end,end);
                else out.push_back({start,end});
            }
            SherpaOnnxDestroySpeechSegment(segment);SherpaOnnxVoiceActivityDetectorPop(vad);
        }
        return out;
    }
    // SenseVoice labels a whole decode, not the precise start/end of a laugh.
    // Keep word timestamps so a long sentence cannot inflate a short laugh.
    struct Recognition {
        std::string text;
        bool laughter = false;
    };
    Recognition recognise(const float* pcm, int n, std::vector<Range>* speech = nullptr, int offset = 0) {
        load_asr();
        auto stream=SherpaOnnxCreateOfflineStream(asr); if(!stream) throw std::runtime_error("ASR stream unavailable");
        SherpaOnnxAcceptWaveformOffline(stream,16000,pcm,n);SherpaOnnxDecodeOfflineStream(asr,stream);
        auto result=SherpaOnnxGetOfflineStreamResult(stream);
        Recognition out;
        if (result) {
            if (result->text) out.text = result->text;
            out.laughter = result->event && std::string(result->event) == "<|Laughter|>";
            if (speech && result->tokens_arr && result->timestamps) {
                for (int i = 0; i < result->count; ++i) {
                    const std::string token = result->tokens_arr[i] ? result->tokens_arr[i] : "";
                    // Repeated syllables can be transcribed laughter. Protect isolated
                    // particles such as は in an otherwise ordinary sentence.
                    const bool repeated = (i > 0 && result->tokens_arr[i-1] && token == result->tokens_arr[i-1]) ||
                        (i+1 < result->count && result->tokens_arr[i+1] && token == result->tokens_arr[i+1]);
                    if ((repeated || result->count == 1) &&
                        (token == "は" || token == "ふ" || token == "へ" || token == "ひ" ||
                         token == "ハ" || token == "フ" || token == "ヘ" || token == "ヒ" || token == "く")) continue;
                    const int pos = offset + std::clamp(int(result->timestamps[i] * 16000), 0, n);
                    speech->push_back({std::max(offset, pos - 1280), std::min(offset + n, pos + 2880)});
                }
            }
            SherpaOnnxDestroyOfflineRecognizerResult(result);
        }
        SherpaOnnxDestroyOfflineStream(stream);
        return out;
    }

    // Trim quiet margins in 10 ms frames and split long pauses between bursts.
    static void active_ranges(const float* pcm, Range gap, std::vector<Range>& out) {
        if (gap.end - gap.start < 2400) return;
        constexpr int frame = 160;
        std::vector<float> power;
        for (int i = gap.start; i < gap.end; i += frame) {
            float sum = 0;
            for (int j = i; j < std::min(i + frame, gap.end); ++j) sum += pcm[j] * pcm[j];
            power.push_back(sum / frame);
        }
        const float threshold = std::max(0.000001f, *std::max_element(power.begin(), power.end()) * .001f);
        Range burst{0, 0};
        for (int i = 0; i < int(power.size()); ++i) {
            if (power[i] < threshold) continue;
            int start = gap.start + i * frame;
            if (!burst.end || start - burst.end >= 3840) {
                if (burst.end - burst.start >= 2400) out.push_back(burst);
                burst.start = start;
            }
            burst.end = std::min(gap.end, start + frame);
        }
        if (burst.end - burst.start >= 2400) out.push_back(burst);
    }

    int laughter_samples(const float* pcm, int n, const std::vector<Range>& speech,
                         const std::vector<Range>& laughs) {
        std::vector<Range> candidates;
        int start = 0;
        for (auto word : speech) {
            active_ranges(pcm, {start, word.start}, candidates);
            start = std::max(start, word.end);
        }
        active_ranges(pcm, {start, n}, candidates);
        // Include laughter missed by the speech VAD. Bound extra decodes for live previews.
        std::stable_sort(candidates.begin(), candidates.end(), [](Range a, Range b) {
            return a.end - a.start > b.end - b.start;
        });
        int total = 0, probes = 0;
        for (auto part : candidates) {
            const int length = part.end - part.start;
            bool detected = std::any_of(laughs.begin(), laughs.end(), [&](Range r) {
                return std::min(r.end, part.end) - std::max(r.start, part.start) >= length / 2;
            });
            if (!detected && length >= 4000 && probes < 3) {
                ++probes;
                detected = recognise(pcm + part.start, length).laughter;
                if (!detected && probes < 3 && (length < 9600 || speech.empty())) {
                    // Retry an ambiguous event with more context. Short chuckles get
                    // two cycles including the decay. Only the original burst counts.
                    std::vector<float> context;
                    if (length < 9600) {
                        const int end = std::min(n, part.end + 640);
                        for (int i = 0; i < 2; ++i)
                            context.insert(context.end(), pcm + part.start, pcm + end);
                    } else {
                        context.assign(pcm + part.start, pcm + part.end);
                        context.resize(std::min(length + 1600, 160000), 0.0f);
                    }
                    ++probes;
                    detected = recognise(context.data(), int(context.size())).laughter;
                }
            }
            if (detected) total += length;
            if (total >= 32000) break;
        }
        // When spoken tokens overlap the entire laugh, we know it occurred
        // but cannot assign the duration of the sentence to it.
        return total == 0 && !laughs.empty() ? 1 : total;
    }
    const char* run(const float* pcm, int n, int use_vad, int* laugh_samples) {
        text.clear();
        auto segments=use_vad?ranges(pcm,n):std::vector<Range>{{0,n}};
        std::vector<Range> speech, laughs;
        for (auto segment : segments) {
            auto result = recognise(pcm + segment.start, segment.end - segment.start,
                                    laugh_samples ? &speech : nullptr, segment.start);
            if (result.laughter) laughs.push_back(segment);
            if (!text.empty()) text += ' ';
            text += result.text;
        }
        if (laugh_samples) *laugh_samples = laughter_samples(pcm, n, speech, laughs);
        return text.c_str();
    }
};
extern "C" {
void* tbcl_speech_new(const char* root) { try{return new Engine(root);}catch(...){return nullptr;} }
const char* tbcl_speech_run(void* engine,const float* pcm,int n,int use_vad,int* laugh_samples) { try {return static_cast<Engine*>(engine)->run(pcm,n,use_vad,laugh_samples);}catch(...){return nullptr;} }
const char* tbcl_speech_ranges(void* engine,const float* pcm,int n) {
    try { auto p=static_cast<Engine*>(engine);auto ranges=p->ranges(pcm,n);p->text="[";
        for(size_t i=0;i<ranges.size();++i){if(i)p->text+=",";p->text+="["+std::to_string(ranges[i].start)+","+std::to_string(ranges[i].end)+"]";}p->text+="]";return p->text.c_str();
    } catch(...) {return nullptr;}
}
void tbcl_speech_free(void* engine) {delete static_cast<Engine*>(engine);}
}
