# Inner Landscapes Studio

An English-language, browser-based studio for making a short audiovisual painting from a photograph and a music excerpt. Try the built-in study or choose local files. The studio uses the center of the image in a 3:2 crop and up to five seconds of audio. Play the result with sound and download a video where canvas recording is supported. MP4 or WebM is selected by the browser.

This stand-alone browser implementation adapts readable methods from the original **Inner Landscapes** research workflow without redistributing its code, weights, or media. The studio computes a log-Mel spectrogram, trains a small Fourier-coordinate MLP for each input pair, and uses its predicted colors to draw accumulating random-walk strokes. Brush width, density, and music response are adjustable. Related work includes [NeuroMV](https://kayoyin.github.io/blog/post/neuromv/). The browser version uses a smaller model and different training settings from the Python version.

The UI and engine have no build dependencies. To preview, run `python3 -m http.server 4173 --bind 127.0.0.1` from this directory and visit `http://127.0.0.1:4173/`. Current browsers with Web Audio and Web Workers are supported. All user media is processed in the browser and discarded when the page closes.

The example uses Albert Bierstadt's public-domain [Among the Sierra Nevada, California](https://www.si.edu/object/saam_1977.107.1) from the Smithsonian American Art Museum and audio synthesized by the studio. The opening still was rendered by the studio from those inputs.
