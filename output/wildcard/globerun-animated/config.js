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
    sfx: { vo: 1.0, ping: 0.34, whoosh: 0.18, stamp: 0.42, riser: 0.22, pop: 0.3, ding: 0.3, bed: 0.0 },   // bed is the optional music pad, off: the reference track is voice-led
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
    brazil: {
      key: 'brazil', name: 'Brazil', NAME: 'BRAZIL', adj: 'Brazilian', plural: 'Brazils', topoName: 'Brazil', iso: 'br',
      flagStripes: ['#009c3b', '#ffdf00', '#009c3b'],
      flagDraw: 'br',                                                // the real flag image from flagcdn (see scene.html flagSrc)
      flagLon: [-74, -28],
      focus: { lat: -10, lon: -52 },
      flagLat: [-34, 6],
      lastLand: { name: 'Catanduanes', NAME: 'CATANDUANES', lat: 13.6, lon: 124.1, fact: 'A Philippine island at the edge of the world', FACT: 'A PHILIPPINE ISLAND AT THE EDGE OF THE WORLD', factIcon: 'flag' },
      lastDrop: { name: 'Philippine Sea', NAME: 'PHILIPPINE SEA', lat: 13.9, lon: 125.1, fact: 'the farthest ocean from Brazil', FACT: 'THE FARTHEST OCEAN FROM BRAZIL' },
      beats: [
        { type: 'country', name: 'Argentina', topo: 'Argentina', iso: 'ar' },
        { type: 'country', name: 'Colombia', topo: 'Colombia', iso: 'co' },
        { type: 'country', name: 'Peru', topo: 'Peru', iso: 'pe' },
        { type: 'city', name: 'Lagos', iso: 'ng', lat: 6.52, lon: 3.38 },
        { type: 'city', name: 'London', iso: 'gb', lat: 51.51, lon: -0.13 },
        { type: 'city', name: 'Cairo', iso: 'eg', lat: 30.04, lon: 31.24 },
        { type: 'city', name: 'Moscow', iso: 'ru', lat: 55.76, lon: 37.62 },
        { type: 'city', name: 'Dubai', iso: 'ae', lat: 25.2, lon: 55.27 },
        { type: 'city', name: 'Tokyo', iso: 'jp', lat: 35.68, lon: 139.69 },
        { type: 'city', name: 'Sydney', iso: 'au', lat: -33.87, lon: 151.21 },
        { type: 'city', name: 'Delhi', iso: 'in', lat: 28.61, lon: 77.21 },
      ],
      cornerFrac: 0.995,
    },
    china: {
      key: 'china', name: 'China', NAME: 'CHINA', adj: 'Chinese', plural: 'Chinas', topoName: 'China', iso: 'cn',
      flagStripes: ['#de2910', '#de2910', '#de2910'],
      flagDraw: 'cn',                                                // the real flag image from flagcdn (see scene.html flagSrc)
      flagLon: [74, 134],
      focus: { lat: 35, lon: 103 },
      flagLat: [20, 50],
      // farthest land from China by the distance field (the Chilean coast near the antipode); the --plan output checks it
      lastLand: { name: 'Southern Chile', NAME: 'SOUTHERN CHILE', lat: -40.9, lon: -73.9, fact: 'A Chilean coast at the edge of the world', FACT: 'A CHILEAN COAST AT THE EDGE OF THE WORLD', factIcon: 'flag' },
      lastDrop: { name: 'South Pacific', NAME: 'SOUTH PACIFIC', lat: -40.4, lon: -75.9, fact: 'the farthest ocean from China', FACT: 'THE FARTHEST OCEAN FROM CHINA' },
      beats: [
        { type: 'country', name: 'India', topo: 'India', iso: 'in' },
        { type: 'country', name: 'Russia', topo: 'Russia', iso: 'ru' },
        { type: 'country', name: 'Japan', topo: 'Japan', iso: 'jp' },
        { type: 'city', name: 'Moscow', iso: 'ru', lat: 55.76, lon: 37.62 },
        { type: 'city', name: 'Dubai', iso: 'ae', lat: 25.2, lon: 55.27 },
        { type: 'city', name: 'Cairo', iso: 'eg', lat: 30.04, lon: 31.24 },
        { type: 'city', name: 'London', iso: 'gb', lat: 51.51, lon: -0.13 },
        { type: 'city', name: 'Sydney', iso: 'au', lat: -33.87, lon: 151.21 },
        { type: 'city', name: 'Los Angeles', iso: 'us', lat: 34.05, lon: -118.24 },
        { type: 'city', name: 'Lima', iso: 'pe', lat: -12.05, lon: -77.04 },
        { type: 'city', name: 'Buenos Aires', iso: 'ar', lat: -34.6, lon: -58.38 },
      ],
      cornerFrac: 0.995,
    },
    india: {
      key: 'india', name: 'India', NAME: 'INDIA', adj: 'Indian', plural: 'Indias', topoName: 'India', iso: 'in',
      flagStripes: ['#ff9933', '#ffffff', '#138808'],                // top to bottom: saffron, white, green (the Ashoka Chakra is not drawn)
      flagLon: [68, 97],
      focus: { lat: 22, lon: 79 },
      flagLat: [8, 35],
      // farthest land from India by the distance field (the Peruvian coast near Lima); the --plan output checks it
      lastLand: { name: 'Peruvian Coast', NAME: 'PERUVIAN COAST', lat: -11.1, lon: -77.6, fact: 'A Peruvian coast at the edge of the world', FACT: 'A PERUVIAN COAST AT THE EDGE OF THE WORLD', factIcon: 'flag' },
      lastDrop: { name: 'South Pacific', NAME: 'SOUTH PACIFIC', lat: -21.9, lon: -97.6, fact: 'the farthest ocean from India', FACT: 'THE FARTHEST OCEAN FROM INDIA' },
      beats: [
        { type: 'country', name: 'Pakistan', topo: 'Pakistan', iso: 'pk' },
        { type: 'country', name: 'China', topo: 'China', iso: 'cn' },
        { type: 'country', name: 'Bangladesh', topo: 'Bangladesh', iso: 'bd' },
        { type: 'city', name: 'Dubai', iso: 'ae', lat: 25.2, lon: 55.27 },
        { type: 'city', name: 'Moscow', iso: 'ru', lat: 55.76, lon: 37.62 },
        { type: 'city', name: 'Cairo', iso: 'eg', lat: 30.04, lon: 31.24 },
        { type: 'city', name: 'Tokyo', iso: 'jp', lat: 35.68, lon: 139.69 },
        { type: 'city', name: 'London', iso: 'gb', lat: 51.51, lon: -0.13 },
        { type: 'city', name: 'Sydney', iso: 'au', lat: -33.87, lon: 151.21 },
        { type: 'city', name: 'New York', iso: 'us', lat: 40.71, lon: -74.01 },
        { type: 'city', name: 'Buenos Aires', iso: 'ar', lat: -34.6, lon: -58.38 },
      ],
      cornerFrac: 0.995,
    },
  };

  const api = { CFG, RUNS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.GR = api;
})(typeof window !== 'undefined' ? window : globalThis);
