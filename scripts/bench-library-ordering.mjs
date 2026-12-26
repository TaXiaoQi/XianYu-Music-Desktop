// Reproducible benchmark for library alphabet/sort hot paths.
// Usage: node scripts/bench-library-ordering.mjs [label]
import { createServer } from 'vite';
import { performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';

const label = process.argv[2] || 'run';

const server = await createServer({
  configFile: false,
  root: process.cwd(),
  logLevel: 'silent',
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true, include: [] },
});

try {
  const alphabet = await server.ssrLoadModule('/src/utils/alphabetIndex.ts');
  const ordering = await server.ssrLoadModule('/src/features/library/viewSortOrdering.ts');

  const { getAlphabetIndexKey, sortItemsByAlphabetIndex, compareByAlphabetIndex } = alphabet;
  const { orderPathsBySortMode, orderPathsByAlbumDetailMode } = ordering;

  // Deterministic PRNG for reproducible workloads.
  let seed = 0x5eed1234;
  const rand = (max) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % max;
  };
  const families = ['林', '陈', '王', '李', '张', '刘', '杨', '黄', '周', '吴', '赵', '孙', '胡', '朱', '高', '何'];
  const words = ['星海', '夜的钢琴曲', '微风', '晴天', '后来', '光年', '远方', '山海', '梦境', '夏日', 'snow', 'river', 'love', 'story', 'dream', 'blue', 'The Beginning', '2024 Remastered'];
  const wraps = ['', '《', '【', '[', '('];
  const wrapClose = ['', '》', '】', ']', ')'];
  const makeTitle = (i) => {
    const w = wraps[i % wraps.length];
    const wc = wrapClose[i % wrapClose.length];
    return `${w}${families[i % families.length]}${words[(i * 7) % words.length]} ${(i * 13) % 997}${wc}`;
  };

  const time = (fn, iterations = 1) => {
    // Warmup once on tiny subset not part of measured arrays is handled by callers.
    const samples = [];
    let out;
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      out = fn(i);
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const median = samples[Math.floor(samples.length / 2)];
    return { medianMs: +median.toFixed(3), minMs: +samples[0].toFixed(3), last: out };
  };

  const results = { label, node: process.version };

  // 1. Artist/catalog comparator cold sort: 8 batches of 6,000 distinct artist strings.
  const coldBatches = Array.from({ length: 8 }, (_, b) =>
    Array.from({ length: 6000 }, (_, i) => `${makeTitle(i + b * 6000)} 歌手${i * 31 + b}`));
  const tCold0 = performance.now();
  let coldSink = 0;
  for (const batch of coldBatches) {
    const sorted = [...batch].sort(compareByAlphabetIndex);
    coldSink += sorted[0].length + sorted[sorted.length - 1].length;
  }
  results.catalogCompareCold8x6kMs = +(performance.now() - tCold0).toFixed(2);
  results.coldSink = coldSink;

  // 1b. Warm catalog re-sort: same 20,000 artist names re-sorted twice (mode toggle).
  const artists20k = Array.from({ length: 20000 }, (_, i) => `${makeTitle(i % 12000)} 艺人${i}`);
  [...artists20k].sort(compareByAlphabetIndex); // prime
  const warm20k = time(() => [...artists20k].sort(compareByAlphabetIndex).length, 5);
  results.catalogWarmResort20kMedianMs = warm20k.medianMs;

  // 2. Warm sortItemsByAlphabetIndex over 30,000 song titles, 5 iterations.
  const titles30k = Array.from({ length: 30000 }, (_, i) => makeTitle(i % 12000));
  sortItemsByAlphabetIndex(titles30k.slice(0, 100), (s) => s); // warm module init
  const warmSort = time(() => sortItemsByAlphabetIndex(titles30k, (s) => s).length, 5);
  results.sortItems30kWarmMedianMs = warmSort.medianMs;

  // 3. Alphabet index scan of 50,000 rows (firstSongIndexByKey pattern), 10 passes.
  const scan50k = time(() => {
    const map = new Map();
    for (let i = 0; i < 50000; i++) {
      const k = getAlphabetIndexKey(titles30k[i % titles30k.length]);
      if (!map.has(k)) map.set(k, i);
    }
    return map.size;
  }, 10);
  results.indexScan50kMedianMs = scan50k.medianMs;

  // 4. orderPathsBySortMode text + numeric over 50,000 paths.
  const N = 50000;
  const paths = Array.from({ length: N }, (_, i) => `D:/Music/${i % 500}/${makeTitle(i)}.flac`);
  const songsById = new Map(paths.map((p, i) => [p, {
    path: p,
    name: makeTitle(i),
    title: makeTitle(i),
    artist: `${families[i % families.length]}${words[i % words.length]}`,
    album: `专辑${i % 800}`,
    added_at: (i * 7919) % 1000000,
    file_modified_at: (i * 104729) % 1000000,
    track_number: `${(i % 40) + 1}`,
    disc_number: `${(i % 2) + 1}`,
  }]));
  const shuffled = [...paths].sort(() => rand(3) - 1);
  const sortTitle = time(() => orderPathsBySortMode(shuffled, 'title', songsById).length, 5);
  results.orderPathsTitle50kMedianMs = sortTitle.medianMs;
  const sortArtist = time(() => orderPathsBySortMode(shuffled, 'artist', songsById).length, 5);
  results.orderPathsArtist50kMedianMs = sortArtist.medianMs;
  const sortNum = time(() => orderPathsBySortMode(shuffled, 'added_at', songsById).length, 5);
  results.orderPathsAddedAt50kMedianMs = sortNum.medianMs;
  const sortTrack = time(() => orderPathsByAlbumDetailMode(shuffled, 'track_number', songsById).length, 3);
  results.orderPathsTrack50kMedianMs = sortTrack.medianMs;

  // 5. Reference correctness digest (hashes of ordered path lists).
  const hashList = (arr) => {
    let h = 2166136261;
    for (const item of arr) {
      const s = typeof item === 'string' ? item : String(item);
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
    }
    return (h >>> 0).toString(16);
  };
  results.digests = {
    sortItems30k: hashList(sortItemsByAlphabetIndex(titles30k.slice(0, 5000), (s) => s)),
    coldSorted: hashList(coldBatches.slice(0, 2).flatMap((b) => [...b].sort(compareByAlphabetIndex))),
    orderTitle: hashList(orderPathsBySortMode(shuffled, 'title', songsById)),
    orderArtist: hashList(orderPathsBySortMode(shuffled, 'artist', songsById)),
    orderAddedAt: hashList(orderPathsBySortMode(shuffled, 'added_at', songsById)),
    orderTrack: hashList(orderPathsByAlbumDetailMode(shuffled, 'track_number', songsById)),
  };

  if (process.argv[3]) {
    writeFileSync(process.argv[3], JSON.stringify(results, null, 2));
  }
  console.log(JSON.stringify({ ...results }, null, 2));
} finally {
  await server.close();
}
