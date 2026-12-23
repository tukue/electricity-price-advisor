import worker from '../../dist/server/index.js';

// Explicit same-origin route; Netlify delivers static files separately.
export const config = {path: '/api/prices'};
export default function prices(request) {
  return worker.fetch(request);
}
