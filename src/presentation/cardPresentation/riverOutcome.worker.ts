import { riverOutcomeFixed, type RiverField } from './riverOutcome';

self.onmessage = ({ data }: MessageEvent<RiverField>) => {
  self.postMessage(riverOutcomeFixed(data));
};
