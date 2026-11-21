'use strict';
// Every tunable number for the Globe run lives here (picture, sound, script). Node and the page both read it.
// A run is data: add a country by adding an entry under RUNS, nothing else changes.
(function (root) {
  const CFG = {
    FPS: 30, W: 1080, H: 1920,
    GOAL: 100,                                   // the multiplier in the title
    grid: { step: 0.25, texStep: 0.1 },          // degrees: distance field, and land/colour texture
    stencilKm: 6371.0088,                        // earth radius used for every distance and area
    scale: 0.6,                                  // fraction of full resolution the globe pixel pass runs at (it is upscaled)
    ms: { milestones: [2, 3, 5, 7] },            // multipliers that get the big centre-top number
    // layout (px at 1080x1920)
    lay: { cx: 540, cy: 860, hookR: 560, titleY: 330, subY: 1440, counterY: 1250, barY: 1305, barX: 138, barW: 804, barH: 34, bigY: 420, chipY: 150, calloutY: 1730, calloutMaxW: 840 },
    pin: { holdSec: 1.9, maxY: 1160 },             // a capture pin stays this long, and is not drawn below maxY (that is the counter)
    glow: { rimPx: 70, edgePx: 5 },              // frontier: bright rim width and edge softness, in screen px
    sky: ['#5fb3ee', '#8ecbf5', '#cfe6f3', '#dccfae'],
    ocean: '#1665c1', red: [212, 28, 30], rimHot: [255, 168, 120],
    pacing: { gap: 0.16, capture: 0.3, hold: { lastq: 0.7, lastname: 0.4, only: 0.5, pile: 0.4, reached: 0.5, pct: 0.8 } },   // seconds
    planets: [                                    // areas in km2, radius relative to Earth, layout on the 1080x1920 canvas
      { key: 'moon', name: 'THE MOON', area: 37.93e6, rel: 0.27, tint: '#8c8c8c', x: 720, y: 330 },
      { key: 'mercury', name: 'MERCURY', area: 74.8e6, rel: 0.38, tint: '#8a7d70', x: 930, y: 400 },
      { key: 'mars', name: 'MARS', area: 144.8e6, rel: 0.53, tint: '#b5603a', x: 830, y: 620 },
      { key: 'venus', name: 'VENUS', area: 460.2e6, rel: 0.95, tint: '#c9a56a', x: 400, y: 800 },
    ],
    pile: { cols: 6, x0: 150, dx: 156, y0: 1130, dy: 82, scale: 0.7 },   // the stack of leftover copies
    endCard: { y1: 250, y2: 390, y3: 510, y4: 625, ogY: 1015, ogW: 900, urlY: 1400, bioY: 1520, subY: 1680, url: 'countrees.org', og: '/og-image.png' },   // branded outro: call to action on top, the Countrees card and address below
    earthPlanet: { x: 320, y: 380, r: 190 },
    sfx: { vo: 1.0, ping: 0.34, whoosh: 0.3, stamp: 0.42, riser: 0.22, pop: 0.3, ding: 0.3, bed: 0.0 },   // bed is the optional music pad, off: the reference track is voice-led
    tts: { voice: 'Microsoft Zira Desktop', rate: 0 },
    end: { holdSec: 4.6 },
  };

  const RUNS = {
    russia: {
      key: 'russia', name: 'Russia', NAME: 'RUSSIA', adj: 'Russian', plural: 'Russias', topoName: 'Russia', iso: 'ru',
      flagStripes: ['#ffffff', '#0039a6', '#d52b1e'],                // top to bottom
      focus: { lat: 62, lon: 95 },                                   // camera anchor inside the country
      hookCam: { lat: 38, lon: 78 },                                 // opening globe view (defaults to focus); Russia keeps its wider Eurasia framing
      flagLat: [41, 82],                                             // latitude span the three flag stripes are spread across on the hook globe
      lastLand: { name: 'Peter I Island', NAME: 'PETER I ISLAND', lat: -68.85, lon: -90.58, fact: 'Named after a Russian tsar', FACT: 'NAMED AFTER A RUSSIAN TSAR', factIcon: 'crown' },
      lastDrop: { name: 'Point Nemo', NAME: 'POINT NEMO', lat: -48.88, lon: -123.39, fact: 'the loneliest spot at sea', FACT: 'THE LONELIEST SPOT AT SEA' },
      // what the run passes on the way, in any order: it is sorted by the distance at which the frontier gets there
      beats: [
        { type: 'country', name: 'Finland', topo: 'Finland', iso: 'fi' },
        { type: 'country', name: 'Belarus', topo: 'Belarus', iso: 'by' },
        { type: 'city', name: 'Berlin', iso: 'de', lat: 52.52, lon: 13.405 },
        { type: 'country', name: 'Ukraine', topo: 'Ukraine', iso: 'ua' },
        { type: 'city', name: 'Tokyo', iso: 'jp', lat: 35.68, lon: 139.69 },
        { type: 'city', name: 'Paris', iso: 'fr', lat: 48.86, lon: 2.35 },
        { type: 'city', name: 'London', iso: 'gb', lat: 51.51, lon: -0.13 },
        { type: 'city', name: 'Delhi', iso: 'in', lat: 28.61, lon: 77.21 },
        { type: 'city', name: 'Los Angeles', iso: 'us', lat: 34.05, lon: -118.24 },
        { type: 'city', name: 'Sydney', iso: 'au', lat: -33.87, lon: 151.21 },
        { type: 'city', name: 'Buenos Aires', iso: 'ar', lat: -34.6, lon: -58.38 },
      ],
      cornerFrac: 0.995,                                             // "only a corner of Antarctica is left" once this share of land is taken
    },
    usa: {
      key: 'usa', name: 'the USA', NAME: 'THE USA', adj: 'American', plural: 'USAs', topoName: 'United States of America', iso: 'us',
      flagStripes: ['#b22234', '#ffffff', '#b22234'],                // top to bottom (hex: the renderer parses these), approximate
      flagDraw: 'us',                                                // three bands above read as Latvia, so scene.html paints the real flag: 13 stripes, blue canton, 50 stars
      flagLon: [-125, -66],                                          // longitude span the flag is spread across on the hook globe (flagLat is the latitude span)
      focus: { lat: 38, lon: -97 },
      flagLat: [24, 50],                                             // the lower 48; Alaska just takes the top stripe
      // farthest land from the USA by the distance field, also the beat the reference video gives ("tiny, freezing, and French"); the --plan output checks it
      lastLand: { name: 'Crozet Islands', NAME: 'CROZET ISLANDS', lat: -46.43, lon: 51.77, fact: 'Tiny, freezing, and French', FACT: 'TINY, FREEZING, AND FRENCH', factIcon: 'flag' },
      lastDrop: { name: 'Point Nemo', NAME: 'POINT NEMO', lat: -48.88, lon: -123.39, fact: 'the loneliest spot at sea', FACT: 'THE LONELIEST SPOT AT SEA' },
      beats: [
        { type: 'country', name: 'Mexico', topo: 'Mexico', iso: 'mx' },
        { type: 'country', name: 'Canada', topo: 'Canada', iso: 'ca' },
        { type: 'country', name: 'Cuba', topo: 'Cuba', iso: 'cu' },
        { type: 'city', name: 'London', iso: 'gb', lat: 51.51, lon: -0.13 },
        { type: 'city', name: 'Paris', iso: 'fr', lat: 48.86, lon: 2.35 },
        { type: 'city', name: 'Berlin', iso: 'de', lat: 52.52, lon: 13.405 },
        { type: 'city', name: 'Moscow', iso: 'ru', lat: 55.76, lon: 37.62 },
        { type: 'city', name: 'Tokyo', iso: 'jp', lat: 35.68, lon: 139.69 },
        { type: 'city', name: 'Sydney', iso: 'au', lat: -33.87, lon: 151.21 },
        { type: 'city', name: 'Buenos Aires', iso: 'ar', lat: -34.6, lon: -58.38 },
        { type: 'city', name: 'Delhi', iso: 'in', lat: 28.61, lon: 77.21 },
      ],
      cornerFrac: 0.995,
    },
  };

  const api = { CFG, RUNS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.GR = api;
})(typeof window !== 'undefined' ? window : globalThis);
