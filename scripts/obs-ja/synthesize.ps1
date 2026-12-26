# Stream only the synthetic 16 kHz mono PCM requested by the trainer.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
$format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
try {
    while ($null -ne ($inputLine = [Console]::ReadLine())) {
        $request = ConvertFrom-Json -InputObject $inputLine
        $synth.SelectVoice($request.voice)
        $synth.Rate = $request.rate
        $audio = [IO.MemoryStream]::new()
        try {
            $synth.SetOutputToAudioStream($audio, $format)
            $synth.Speak($request.text)
            $synth.SetOutputToNull()
            [Console]::WriteLine([Convert]::ToBase64String($audio.ToArray()))
        } finally { $audio.Dispose() }
    }
} finally { $synth.Dispose() }
