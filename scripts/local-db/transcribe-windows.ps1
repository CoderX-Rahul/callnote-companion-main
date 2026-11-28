param([int] $SampleRate = 16000)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech

$inputAudio = [IO.MemoryStream]::new()
$recognizer = $null
try {
  [Console]::OpenStandardInput().CopyTo($inputAudio)
  $inputAudio.Position = 0
  $recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::new(
    [Globalization.CultureInfo]::GetCultureInfo('en-US')
  )
  $recognizer.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
  $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(
    $SampleRate,
    [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
    [System.Speech.AudioFormat.AudioChannel]::Mono
  )
  $recognizer.SetInputToAudioStream($inputAudio, $format)
  $recognizer.InitialSilenceTimeout = [TimeSpan]::FromSeconds(2)
  $recognizer.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(450)
  while ($true) {
    $result = $recognizer.Recognize()
    if ($null -eq $result) { break }
    [Console]::WriteLine($result.Text)
  }
} finally {
  if ($recognizer) { $recognizer.Dispose() }
  $inputAudio.Dispose()
}
