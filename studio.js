import {EXAMPLE_SECONDS, MAX_SECONDS, exampleAudio} from './painting.js';
const exampleImage = './appledore.jpg';
const createPaintingWorker = () => new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});

const byId = id => document.getElementById(id);
const photo = byId('photo');
const music = byId('music');
const start = byId('start');
const clipLength = byId('clip-length');
const excerptPlay = byId('excerpt-play');
const generate = byId('generate');
const example = byId('example');
const canvas = byId('canvas');
const play = byId('play');
const canvasPlay = byId('canvas-play');
const download = byId('download');
const status = byId('status');
const progress = byId('progress');
const paintingContext = canvas.getContext('2d', {alpha: false});
const settingsInputs = ['width', 'density', 'motion'].map(byId);
const controlLabels = [
  ['Fine', 'Narrow', 'Medium', 'Wide', 'Broad'],
  ['Sparse', 'Light', 'Medium', 'Dense', 'Full'],
  ['Still', 'Subtle', 'Medium', 'Strong', 'Intense'],
];
const canRecord = typeof MediaRecorder !== 'undefined' && typeof canvas.captureStream === 'function';
let audioContext;
let loadedPhoto;
let loadedAudio;
let excerptSource;
let painting;
let worker;
let playing;
let readingAudio = false;
let running = false;
let recording = false;
let changed = false;
let readyMessage = '';

function getAudioContext() {
  const AudioEngine = window.AudioContext || window.webkitAudioContext;
  if (!AudioEngine) throw new Error('This browser cannot play or decode the music. Try a current Chrome, Firefox, or Safari.');
  audioContext ??= new AudioEngine();
  return audioContext;
}

function renderControls() {
  const locked = running || recording;
  for (const field of [photo, music, ...settingsInputs]) field.disabled = locked;
  start.disabled = locked || !loadedAudio || Number(start.max) === 0;
  clipLength.disabled = locked || !loadedAudio || Number(clipLength.max) === Number(clipLength.min);
  excerptPlay.disabled = locked || !loadedAudio;
  example.disabled = locked || readingAudio;
  generate.disabled = locked || !loadedPhoto || !loadedAudio;
  play.disabled = locked || !painting;
  canvasPlay.hidden = locked || !painting || Boolean(playing);
  download.disabled = locked || !painting || !canRecord;
}

function markChanged() {
  if (painting && !running && !recording) {
    changed = true;
    status.textContent = 'Inputs changed. Generate again to update the painting.';
  }
}

function fieldNote(id, message, error = false) {
  const note = byId(id);
  note.textContent = message;
  note.toggleAttribute('data-error', error);
}

photo.addEventListener('change', async () => {
  const file = photo.files[0];
  loadedPhoto = undefined;
  markChanged();
  renderControls();
  fieldNote('photo-note', '');
  if (!file) return;
  if (!/\.(jpe?g|png|webp)$/i.test(file.name)) {
    fieldNote('photo-note', 'Choose a JPG, PNG, or WebP file. Convert HEIC or HEIF to JPG first.', true);
    return;
  }
  if (file.size > 25 * 1024 * 1024) {
    fieldNote('photo-note', 'This photograph is larger than 25 MB. Choose a smaller copy.', true);
    return;
  }
  fieldNote('photo-note', 'Reading photograph…');
  try {
    const image = await getImage(file);
    if (photo.files[0] !== file) return;
    loadedPhoto = image;
    fieldNote('photo-note', 'Photograph ready.');
  } catch {
    if (photo.files[0] === file) fieldNote('photo-note', 'This image could not be opened. Try exporting it as a fresh JPG or PNG.', true);
  } finally {
    if (photo.files[0] === file) renderControls();
  }
});

function formatTime(seconds) {
  const hundredth = Math.round(seconds * 100);
  const minutes = Math.floor(hundredth / 6000);
  const wholeSeconds = String(Math.floor(hundredth / 100) % 60).padStart(2, '0');
  const fraction = String(hundredth % 100).padStart(2, '0').replace(/0+$/, '');
  return minutes + ':' + wholeSeconds + (fraction ? '.' + fraction : '');
}

function displayExcerpt() {
  const length = Number(clipLength.value);
  const lastStart = Math.max(0, loadedAudio.duration - length);
  start.max = Math.floor((lastStart + 1e-8) * 100) / 100;
  const from = Number(start.value);
  byId('clip-time').value = formatTime(from);
  byId('length-time').value = length + ' s';
  byId('clip-end').textContent = formatTime(from) + ' to ' + formatTime(from + length);
  renderControls();
}

music.addEventListener('change', async () => {
  stopExcerpt();
  const file = music.files[0];
  byId('clip').hidden = true;
  loadedAudio = undefined;
  readingAudio = false;
  start.value = 0;
  markChanged();
  renderControls();
  fieldNote('music-note', '');
  if (!file) return;
  if (!/\.(mp3|wav|m4a|flac|ogg)$/i.test(file.name)) {
    fieldNote('music-note', 'Choose an MP3, WAV, M4A, FLAC, or OGG file.', true);
    return;
  }
  if (file.size > 30 * 1024 * 1024) {
    fieldNote('music-note', 'This audio is larger than 30 MB. Choose a smaller copy.', true);
    return;
  }
  readingAudio = true;
  renderControls();
  fieldNote('music-note', 'Reading music…');
  try {
    const decoded = await getAudioContext().decodeAudioData(await file.arrayBuffer());
    if (music.files[0] !== file) return;
    if (decoded.duration < 0.15) {
      fieldNote('music-note', 'This file is shorter than 0.15 seconds. Choose a longer excerpt.', true);
      return;
    }
    loadedAudio = decoded;
    clipLength.max = Math.floor(Math.min(decoded.duration, MAX_SECONDS) * 100) / 100;
    clipLength.value = clipLength.max;
    byId('clip').hidden = false;
    displayExcerpt();
    fieldNote('music-note', 'Music ready · ' + formatTime(decoded.duration));
  } catch {
    if (music.files[0] !== file) return;
    fieldNote('music-note', 'This browser could not decode the audio. Try an MP3 or WAV file.', true);
  } finally {
    if (music.files[0] === file) {
      readingAudio = false;
      renderControls();
    }
  }
});

for (const control of [start, clipLength]) {
  control.addEventListener('input', () => {
    stopExcerpt();
    displayExcerpt();
    markChanged();
  });
}

for (const [index, input] of settingsInputs.entries()) {
  input.addEventListener('input', () => {
    document.querySelector('output[for="' + input.id + '"]').value = controlLabels[index][input.value - input.min];
    markChanged();
  });
}

async function getImage(file) {
  const objectURL = URL.createObjectURL(file);
  const image = new Image();
  image.src = objectURL;
  try {
    await image.decode();
    const staging = document.createElement('canvas');
    staging.width = 384;
    staging.height = 256;
    const context = staging.getContext('2d', {willReadFrequently: true});
    const scale = Math.max(staging.width / image.width, staging.height / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    context.fillStyle = '#131612';
    context.fillRect(0, 0, staging.width, staging.height);
    context.drawImage(image, (staging.width - width) / 2, (staging.height - height) / 2, width, height);
    return context.getImageData(0, 0, staging.width, staging.height);
  } finally {
    URL.revokeObjectURL(objectURL);
  }
}

function audioExcerpt(buffer, seconds, duration) {
  const context = getAudioContext();
  const offset = Math.round(seconds * buffer.sampleRate);
  const length = Math.min(buffer.length - offset, Math.round(duration * buffer.sampleRate));
  const excerpt = context.createBuffer(Math.min(2, buffer.numberOfChannels), length, buffer.sampleRate);
  for (let channel = 0; channel < excerpt.numberOfChannels; channel++) {
    excerpt.copyToChannel(buffer.getChannelData(channel).subarray(offset, offset + length), channel);
  }
  return excerpt;
}

function selectedExcerpt() {
  return audioExcerpt(loadedAudio, Number(start.value), Number(clipLength.value));
}

function stopExcerpt() {
  const source = excerptSource;
  excerptSource = undefined;
  if (source) source.stop();
  excerptPlay.textContent = 'Preview excerpt';
}

excerptPlay.addEventListener('click', async () => {
  if (excerptSource) {
    stopExcerpt();
    return;
  }
  stopPlayback();
  try {
    const context = getAudioContext();
    await context.resume();
    if (excerptPlay.disabled || excerptSource || playing) return;
    const source = context.createBufferSource();
    source.buffer = selectedExcerpt();
    source.connect(context.destination);
    source.onended = () => {
      source.disconnect();
      if (excerptSource === source) {
        excerptSource = undefined;
        excerptPlay.textContent = 'Preview excerpt';
      }
    };
    source.start();
    excerptSource = source;
    excerptPlay.textContent = 'Stop excerpt';
  } catch {
    fieldNote('music-note', 'The excerpt could not play. Try again or choose a different file.', true);
  }
});

function audioWithVisualTail(audio, duration) {
  const length = Math.ceil(audio.sampleRate * duration);
  const padded = getAudioContext().createBuffer(audio.numberOfChannels, length, audio.sampleRate);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    padded.copyToChannel(audio.getChannelData(channel), channel);
  }
  return padded;
}

function runWorker(currentWorker, image, audio) {
  const pcm = audio.getChannelData(0).slice();
  const settings = Object.fromEntries(settingsInputs.map(input => [input.id, Number(input.value)]));
  return new Promise((resolve, reject) => {
    currentWorker.onmessage = ({data}) => {
      if (data.error) { reject(new Error(data.error)); return; }
      if (data.painting) { resolve(data.painting); return; }
      progress.value = data.percent;
      if (status.textContent !== data.stage + '…') status.textContent = data.stage + '…';
    };
    currentWorker.onerror = () => reject(new Error('The painting engine could not start. Reload the page and try again.'));
    currentWorker.postMessage({image, pcm, sampleRate: audio.sampleRate, settings}, [image.data.buffer, pcm.buffer]);
  });
}

let activeJob;
async function makePainting(useExample) {
  stopExcerpt();
  stopPlayback();
  const job = {};
  activeJob = job;
  running = true;
  progress.value = 0;
  byId('progress-panel').hidden = false;
  status.textContent = 'Preparing the photograph and music…';
  renderControls();
  try {
    const audio = useExample ? getAudioContext().createBuffer(1, 22050 * EXAMPLE_SECONDS, 22050) : selectedExcerpt();
    if (useExample) audio.copyToChannel(exampleAudio(audio.sampleRate), 0);
    const image = useExample ? await fetch(exampleImage).then(response => {
      if (!response.ok) throw new Error('The example image could not be loaded.');
      return response.blob();
    }).then(getImage) : new ImageData(loadedPhoto.data.slice(), loadedPhoto.width, loadedPhoto.height);
    if (activeJob !== job) return;
    worker = createPaintingWorker();
    const result = await Promise.race([
      runWorker(worker, image, audio),
      new Promise((resolve, reject) => { job.cancel = () => reject(new Error('Canceled')); }),
    ]);
    painting = {...result, audio: audioWithVisualTail(audio, result.duration)};
    changed = false;
    canvas.width = result.width;
    canvas.height = result.height;
    byId('still').hidden = true;
    canvas.hidden = false;
    showFrame(painting.frames.length - 1);
    const timing = result.duration - audio.duration > 0.6
      ? `${result.duration.toFixed(1)} s video · ${audio.duration.toFixed(1)} s of sound, then a quiet finish`
      : `${result.duration.toFixed(1)} s video ready`;
    readyMessage = `${timing}${useExample ? ' · The Little Pond, Appledore' : ''}. Press Play video to watch with sound.`;
    status.textContent = readyMessage;
  } catch (error) {
    if (activeJob === job) status.textContent = error.message;
  } finally {
    if (activeJob === job) finishJob();
  }
}

function finishJob() {
  worker?.terminate();
  worker = undefined;
  activeJob = undefined;
  running = false;
  byId('progress-panel').hidden = true;
  renderControls();
}

generate.addEventListener('click', () => makePainting(false));
example.addEventListener('click', () => makePainting(true));
byId('cancel').addEventListener('click', () => {
  activeJob?.cancel?.();
  finishJob();
  status.textContent = 'Generation canceled.';
});

function showFrame(index) {
  const pixels = new Uint8ClampedArray(painting.frames[index]);
  paintingContext.putImageData(new ImageData(pixels, painting.width, painting.height), 0, 0);
}

function animate(destination, delay = 0) {
  const context = getAudioContext();
  const current = painting;
  const source = context.createBufferSource();
  source.buffer = current.audio;
  source.connect(destination);
  const firstBeat = context.currentTime + delay;
  let frame = -1;
  let request;
  let done;
  let settled = false;
  const completion = new Promise(resolve => { done = resolve; });
  const setFrame = () => {
    const elapsed = context.currentTime - firstBeat;
    const index = Math.max(0, Math.min(current.frames.length - 1, Math.floor(elapsed * current.fps)));
    if (index !== frame) {
      showFrame(index);
      frame = index;
    }
    request = requestAnimationFrame(setFrame);
  };
  const finish = completed => {
    if (settled) return;
    settled = true;
    cancelAnimationFrame(request);
    if (completed) showFrame(current.frames.length - 1);
    source.disconnect();
    done();
  };
  source.onended = () => finish(true);
  setFrame();
  source.start(firstBeat);
  return {
    completion,
    stop: () => {
      if (settled) return;
      source.stop();
      finish(false);
    },
  };
}

function stopPlayback() {
  playing?.stop();
  playing = undefined;
  play.textContent = 'Play video';
  renderControls();
}

canvasPlay.addEventListener('click', () => play.click());
play.addEventListener('click', async () => {
  stopExcerpt();
  if (playing) {
    stopPlayback();
    return;
  }
  try {
    const context = getAudioContext();
    await context.resume();
    if (playing || running || recording || !painting) return;
    const preview = animate(context.destination);
    playing = preview;
    play.textContent = 'Stop';
    renderControls();
    await preview.completion;
    if (playing === preview) {
      playing = undefined;
      play.textContent = 'Play video';
      renderControls();
    }
  } catch {
    status.textContent = 'Audio playback could not start. Try pressing Play again.';
  }
});

function downloadFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

download.addEventListener('click', async () => {
  if (!canRecord || recording || !painting) return;
  stopExcerpt();
  stopPlayback();
  recording = true;
  renderControls();
  status.textContent = 'Recording your video. Keep this tab open…';
  let stream;
  let destination;
  let animation;
  try {
    const context = getAudioContext();
    await context.resume();
    destination = context.createMediaStreamDestination();
    showFrame(0);
    stream = canvas.captureStream(painting.fps);
    stream.addTrack(destination.stream.getAudioTracks()[0]);
    const formats = [
      'video/mp4;codecs=avc1.42001E,mp4a.40.2',
      'video/mp4;codecs=avc1,mp4a.40.2',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/mp4',
      'video/webm',
    ];
    const supported = formats.find(type => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, supported ? {mimeType: supported} : {});
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const completed = new Promise((resolve, reject) => {
      recorder.onstop = resolve;
      recorder.onerror = () => reject(new Error('Video recording failed.'));
    });
    recorder.start();
    animation = animate(destination, 0.12);
    const wasRecorded = completed.then(() => true);
    const audioFinished = animation.completion.then(() => false);
    if (!await Promise.race([wasRecorded, audioFinished])) {
      if (recorder.state !== 'inactive') recorder.stop();
      await completed;
    }
    const type = recorder.mimeType || chunks[0]?.type || 'video/webm';
    if (!chunks.length) throw new Error('The recorder produced an empty video.');
    downloadFile(new Blob(chunks, {type}), 'inner-landscape.' + (type.includes('mp4') ? 'mp4' : 'webm'));
    status.textContent = changed ? 'Previous painting saved. Generate again to use the new inputs.' : 'Video saved.';
  } catch {
    status.textContent = readyMessage + ' Video export failed in this browser.';
  } finally {
    animation?.stop();
    stream?.getTracks().forEach(track => track.stop());
    destination?.stream.getTracks().forEach(track => track.stop());
    recording = false;
    renderControls();
  }
});

if (!canRecord) {
  byId('export-note').hidden = false;
}
renderControls();
