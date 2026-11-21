"""Word-level transcript of a voiceover take, written into its .sync.json so the video's captions show what is actually said.
   python align_words.py "<take>.wav"      (reads and updates <take>.sync.json beside it; keeps the "t" cue times)
   Needs faster-whisper and ffmpeg. The take is decoded with ffmpeg and handed over as raw samples."""
import json, os, subprocess, sys
import numpy as np
from faster_whisper import WhisperModel

wav = sys.argv[1]; sync = os.path.splitext(wav)[0] + '.sync.json'
raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', wav, '-f', 'f32le', '-ac', '1', '-ar', '16000', '-'], capture_output=True, check=True).stdout
segs, _ = WhisperModel('base.en', device='cpu', compute_type='int8').transcribe(np.frombuffer(raw, dtype=np.float32), language='en', word_timestamps=True)
words = []
for s in segs:
    for w in s.words:
        t = w.word.strip()
        if not t: continue
        if words and t[0] in '.%,' and len(t) <= 3 and not t[0].isalnum():   # ".4" after "9", "%" after "38": glue to the previous word
            words[-1]['w'] += t; words[-1]['t1'] = round(w.end, 2); continue
        words.append({'w': t, 't0': round(w.start, 2), 't1': round(w.end, 2)})
data = json.load(open(sync, encoding='utf-8')) if os.path.exists(sync) else {}
data['words'] = words; data['transcript'] = ' '.join(w['w'] for w in words)
json.dump(data, open(sync, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
print(data['transcript'])
