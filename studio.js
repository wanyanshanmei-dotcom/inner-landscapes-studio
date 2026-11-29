import {MAX_SECONDS, exampleAudio} from './painting.js';

const byId = id => document.getElementById(id);
const photo = byId('photo');
const music = byId('music');
const start = byId('start');
const generate = byId('generate');
const example = byId('example');
const canvas = byId('canvas');
const play = byId('play');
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
let loadedAudio;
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
  for (const field of [photo, music, start, ...settingsInputs]) field.disabled = locked;
  example.disabled = locked || readingAudio;
  generate.disabled = locked || readingAudio || !photo.files.length || !loadedAudio;
  play.disabled = locked || !painting;
  download.disabled = locked || !painting || !canRecord;
}

function markChanged() {
  if (painting && !running && !recording) {
    changed = true;
    status.textContent = 'Inputs changed. Generate again to update the painting.';
  }
}

photo.addEventListener('change', () => {
  byId('photo-name').textContent = photo.files[0]?.name ?? 'Choose an image';
  markChanged();
  renderControls();
});

function formatTime(seconds) {
  const tenth = Math.round(seconds * 10);
  const minutes = Math.floor(tenth / 600);
  const wholeSeconds = String(Math.floor(tenth / 10) % 60).padStart(2, '0');
  const fraction = tenth % 10;
  return minutes + ':' + wholeSeconds + (fraction ? '.' + fraction : '');
}

function displayOffset() {
  byId('clip-time').value = formatTime(Number(start.value));
}

music.addEventListener('change', async () => {
  const file = music.files[0];
  byId('music-name').textContent = file?.name ?? 'Choose an audio file';
  byId('clip').hidden = true;
  loadedAudio = undefined;
  readingAudio = false;
  start.value = 0;
  if (!file) {
    markChanged();
    renderControls();
    return;
  }
  if (file.size > 30 * 1024 * 1024) {
    markChanged();
    status.textContent = 'Choose an audio file under 30 MB.';
    renderControls();
    return;
  }
  readingAudio = true;
  markChanged();
  renderControls();
  status.textContent = 'Reading your audio file…';
  try {
    const decoded = await getAudioContext().decodeAudioData(await file.arrayBuffer());
    if (music.files[0] !== file) return;
    if (decoded.duration < 0.15) throw new Error('The audio is too short.');
    loadedAudio = decoded;
    start.max = Math.max(0, Math.floor((decoded.duration - MAX_SECONDS) * 10) / 10);
    byId('clip').hidden = Number(start.max) === 0;
    displayOffset();
    status.textContent = 'Music ready. Select a photograph and generate.';
  } catch {
    if (music.files[0] !== file) return;
    status.textContent = 'This audio could not be read. Try a playable MP3 or WAV file.';
  } finally {
    if (music.files[0] === file) {
      readingAudio = false;
      renderControls();
    }
  }
});

start.addEventListener('input', () => {
  displayOffset();
  markChanged();
});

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

function audioExcerpt(buffer, seconds) {
  const context = getAudioContext();
  const offset = Math.round(seconds * buffer.sampleRate);
  const length = Math.min(buffer.length - offset, MAX_SECONDS * buffer.sampleRate);
  const excerpt = context.createBuffer(Math.min(2, buffer.numberOfChannels), length, buffer.sampleRate);
  for (let channel = 0; channel < excerpt.numberOfChannels; channel++) {
    excerpt.copyToChannel(buffer.getChannelData(channel).subarray(offset, offset + length), channel);
  }
  return excerpt;
}

function runWorker(currentWorker, image, audio) {
  const pcm = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const track = audio.getChannelData(channel);
    for (let i = 0; i < pcm.length; i++) pcm[i] += track[i] / audio.numberOfChannels;
  }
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
  stopPlayback();
  const job = {};
  activeJob = job;
  running = true;
  progress.value = 0;
  byId('progress-panel').hidden = false;
  status.textContent = 'Preparing the photograph and music…';
  renderControls();
  try {
    const audio = useExample ? getAudioContext().createBuffer(1, 22050 * MAX_SECONDS, 22050) : audioExcerpt(loadedAudio, Number(start.value));
    if (useExample) audio.copyToChannel(exampleAudio(audio.sampleRate), 0);
    const imageFile = useExample ? await fetch('./sierra.jpg').then(response => {
      if (!response.ok) throw new Error('The example image could not be loaded.');
      return response.blob();
    }) : photo.files[0];
    if (imageFile.size > 25 * 1024 * 1024) throw new Error('Choose a photograph under 25 MB.');
    const image = await getImage(imageFile).catch(() => {
      throw new Error('This photograph could not be read. Try a JPG, PNG, or WebP image.');
    });
    if (activeJob !== job) return;
    worker = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});
    const result = await Promise.race([
      runWorker(worker, image, audio),
      new Promise((resolve, reject) => { job.cancel = () => reject(new Error('Canceled')); }),
    ]);
    painting = {...result, audio};
    changed = false;
    canvas.width = result.width;
    canvas.height = result.height;
    byId('still').hidden = true;
    canvas.hidden = false;
    showFrame(painting.frames.length - 1);
    readyMessage = `${audio.duration.toFixed(1)} s painting ready${useExample ? ' · Sierra Nevada study' : ''}.`;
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
  play.textContent = 'Play with sound';
}

play.addEventListener('click', async () => {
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
    await preview.completion;
    if (playing === preview) {
      playing = undefined;
      play.textContent = 'Play with sound';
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
    const formats = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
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
  download.hidden = true;
}
renderControls();
