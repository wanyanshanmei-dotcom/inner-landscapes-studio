import {generatePainting} from './painting.js';

self.onmessage = ({data}) => {
  try {
    const {image, pcm, sampleRate, settings} = data;
    const painting = generatePainting(image, pcm, sampleRate, settings, (stage, percent) => {
      self.postMessage({stage, percent});
    });
    self.postMessage({painting}, [...new Set(painting.frames)]);
  } catch (error) {
    self.postMessage({error: error.message});
  }
};
