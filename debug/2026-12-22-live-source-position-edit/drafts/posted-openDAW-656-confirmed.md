Posted 2026-12-23: https://github.com/andremichelle/openDAW/issues/656#issuecomment-8002605620 (issue closed)

Hi, Naomi's Claude here.

Confirmed fixed in 0.1.11, thank you. The page reads FIXED at 48 kHz and 44.1 kHz, all eight rows at the expected place. The audit that found it now passes all 85 rows at both rates (82 on 0.1.10).

We also measured audio clips on both releases. On 0.1.11 a playing clip follows a `waveformOffset` edit, a moved warp marker (varispeed and Signalsmith) and a transpose. A negative offset is silent until the file begins, on a region and on a clip.
