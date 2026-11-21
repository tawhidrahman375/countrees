/*
 * SITE_CONFIG: every business fact, legal link, plan and public setting the site shows.
 * Fill the [TODO: ...] values here. The legal pages, the footer, the subscription disclosure, the paywall and the checkout
 * consent text all read this one object. A value that still starts with "[TODO" is highlighted on the page.
 * Nothing in here is a real company detail. None of it was invented.
 *
 * This file is public. It holds the Supabase URL and the anon key, which are meant to be public: with row level security on and no
 * policies, they can only sign a player in. The service role key, the Stripe keys and the webhook secret are server-side only (.env.example).
 * The /api functions require this file too, for the plans and the legal text.
 */
var SITE_CONFIG = {
  product: 'Countrees',
  legalName: 'Tawhid Web Services',
  email: 'nocturnalappsupport@gmail.com',
  address: 'London, United Kingdom',
  jurisdiction: 'the laws of England and Wales, and disputes go to the courts of England and Wales',
  effectiveDate: '7 October 2026',
  minAge: 13,

  apiBase: '/api',                                         // where the serverless functions live

  // Supabase Auth. Only these two values appear in the browser. The same project URL is in the CSP connect-src: the meta tag in index.html and the header in vercel.json.
  supabase: {
    url: 'https://jqlotapclvxyupmivjmz.supabase.co',
    anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpxbG90YXBjbHZ4eXVwbWl2am16Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTExNDEyNTAsImV4cCI6MjEwNjcxNzI1MH0.WxNtVnx2cbMK0e5-Wv2sjHobsv1O9JyGOkI-arGjQkg'
  },

  // Free Pro launch spots and the feedback form (prospots.js). The counter lives in Supabase (table pro_spots, function claim_pro_spot, see
  // supabase/migrations). The Web3Forms access key is public by design: it can only send the form to the owner's inbox. api.web3forms.com is in the CSP connect-src.
  proSpots: {
    total: 10,                 // the size of the launch, for the meter (the live count itself comes from Supabase)
    lowAt: 3,                  // at or below this many spots left the count turns red
    pollMs: 10000,             // how often the page re-reads the count while it is visible
    web3forms: { url: 'https://api.web3forms.com/submit', accessKey: '9e1bf8a4-ea02-4f25-8a44-024fac5c5638' },
    modes: ['Classic', 'Country Knockout', 'Lost Signal', 'All Countries', 'Capital Dash', 'Corridor', 'Flag Finder', 'Shape Guesser', 'Border Quiz', 'Population Rank', 'Shape Match']
  },

  // PostHog product analytics (EU cloud). The project key is public by design: it can only add events. Nothing runs until the player presses Accept on
  // the consent banner (analytics.js), and the server-side subscription events (api/_lib/analytics.js) need that same choice. The ingestion host is also
  // in the CSP connect-src: the meta tag in index.html and the header in vercel.json. The library is pinned in the <head> of index.html (version + SRI hash).
  analytics: {
    posthog: { key: 'phc_xxwwLMHW25DYeeXBcZmCyWRt32Nh4VupA9SXoR8YKLXq', host: 'https://eu.i.posthog.com' }
  },

  // Shown in the footer of every page (index.html and all the legal pages), built by site.js. The ODbL asks for this attribution in any public use of the
  // country data. \u00a9 is the copyright sign.
  attribution: {
    before: 'Country data \u00a9 contributors, ',
    linkLabel: 'Open Database Licence',
    href: 'https://opendatacommons.org/licenses/odbl/',
    after: ' (ODbL)'
  },

  // pages, in footer order
  links: [
    { label: 'Privacy', href: 'privacy.html' },
    { label: 'Terms', href: 'terms.html' },
    { label: 'Refunds', href: 'refunds.html' },
    { label: 'Cookies', href: 'cookies.html' },
    { label: 'Contact', href: 'contact.html' },
    { label: 'Manage billing', href: 'index.html?billing=1' }
  ],

  // The subscription shown next to every buy button. Amounts are in minor units (cents). The price IDs live in the server environment.
  subscription: {
    enabled: true,
    name: 'Countrees subscription',
    currency: 'USD',
    plans: {
      monthly: { interval: 'month', months: 1, amountCents: 499, label: 'Monthly' },
      yearly: { interval: 'year', months: 12, amountCents: 2999, label: 'Yearly' }
    },
    taxNote: 'No tax is added at checkout, so you pay the price shown.',
    cancelHow: 'Open your Profile and press Manage billing. You can also use the link in your Stripe receipt.',
    coolingOffNote: 'At checkout you confirm the price, the automatic renewal and the 14 day cooling-off terms for digital purchases.',
    termsHref: 'terms.html',
    refundsHref: 'refunds.html'
  },

  // Shown in the footer. The flagcdn.com, world-atlas, mledoze, samayo and World Bank licences were checked against their own pages and repositories.
  // The D3, topojson-client, Supabase JS and Google Fonts licences are from general knowledge: confirm them before launch.
  credits: [
    { name: 'flagcdn.com', use: 'Flag images, requested from flagcdn.com while you play.',
      licence: 'Flagpedia states its flag images are public domain, based on vector files from Wikimedia Commons.',
      url: 'https://flagpedia.net' },
    { name: 'world-atlas and Natural Earth', use: 'World map outlines (countries-50m and countries-110m), loaded from the jsDelivr CDN.',
      licence: 'world-atlas is ISC licensed. It redistributes Natural Earth data, which Natural Earth places in the public domain.', url: 'https://github.com/topojson/world-atlas' },
    { name: 'mledoze/countries (world-countries)', use: 'Country names, codes, capitals, borders and regions in data.js.',
      licence: 'Country data \u00a9 contributors, Open Database Licence (ODbL). data.js is built from it, so data.js is offered under the same licence.', licenceLink: { text: 'Open Database Licence', href: 'https://opendatacommons.org/licenses/odbl/' },
      url: 'https://github.com/mledoze/countries' },
    { name: 'World Bank Open Data, Population, total (SP.POP.TOTL)', use: 'Country populations (the 2025 figures) in data.js. They were copied in and matched to countries by code, and Kosovo is matched to the World Bank code XKX. The World Bank compiles them from UN World Population Prospects, national statistical offices, Eurostat and the UN Population and Vital Statistics Report.',
      licence: 'CC BY 4.0.', licenceLink: { text: 'CC BY 4.0', href: 'https://creativecommons.org/licenses/by/4.0/' }, url: 'https://data.worldbank.org/indicator/SP.POP.TOTL' },
    { name: 'samayo/country-json', use: 'Country populations (about 2018) for the few entries in data.js that the World Bank has no figure for.',
      licence: 'MIT. The repository does not say where its figures come from.', url: 'https://github.com/samayo/country-json' },
    { name: 'D3 and topojson-client', use: 'Map projection and drawing, loaded from the jsDelivr CDN.', licence: 'ISC.', url: 'https://d3js.org' },
    { name: 'PostHog JS', use: 'Optional product analytics, loaded from the jsDelivr CDN. It sends nothing unless you press Accept on the consent banner.', licence: 'MIT.', url: 'https://github.com/PostHog/posthog-js' },
    { name: 'Supabase JS', use: 'Sign-in for accounts, loaded from the jsDelivr CDN only when you sign in or already have a session.', licence: 'MIT.', url: 'https://github.com/supabase/supabase-js' },
    { name: 'Google Fonts', use: 'Bricolage Grotesque, Figtree and JetBrains Mono, loaded from fonts.googleapis.com and fonts.gstatic.com.', licence: 'SIL Open Font License 1.1.', url: 'https://fonts.google.com' }
  ]
};
if (typeof window !== 'undefined') window.SITE_CONFIG = SITE_CONFIG;
if (typeof module !== 'undefined' && module.exports) module.exports = SITE_CONFIG;
