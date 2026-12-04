import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const smart = await import(pathToFileURL(join(root, 'js/smart.js')).href);
const platforms = JSON.parse(readFileSync(join(root, 'data/platforms.json'), 'utf8'));
const catalog = JSON.parse(readFileSync(join(root, 'data/catalog.json'), 'utf8'));

const cases = [
  { q: 'прошить фары ф30', expect: 'f30-halogen-to-led' },
  { q: 'прошить фары F30', expect: 'f30-halogen-to-led' },
  { q: 'фары F10 Full LED', expect: 'f10-halogen-to-full-led' },
  { q: 'поменял на F10 фары старые на новые Full LED', expect: 'f10-halogen-to-full-led' },
  { q: 'русский M3 2017', expect: 'f8x-2015-2018-russian-language' },
  { q: 'русский язык в M3 2017', expect: 'f8x-2015-2018-russian-language' },
  { q: 'G42 русский', expect: 'g42-2023-us-russian-language' },
  { q: 'HU_MGU FinishedWithError Lite HTTP 190', expect: 'troubleshoot-hu-mgu-tal-psdz-lite' },
  { q: 'файлов нет в PSdZData Lite прошивка HU_MGU', expect: 'troubleshoot-hu-mgu-tal-psdz-lite' },
];

let failed = 0;
for (const c of cases) {
  const parsed = smart.parseQuery(c.q, '', platforms);
  const ranked = smart.rankJobs(catalog, parsed, platforms);
  const top = ranked[0]?.job?.id;
  const ok = top === c.expect;
  if (!ok) failed++;
  console.log(ok ? 'PASS' : 'FAIL', JSON.stringify({ q: c.q, chassis: parsed.chassis, intents: parsed.intents, top, expect: c.expect }));
}
if (failed) {
  console.error(`\n${failed} failed`);
  process.exit(1);
}
console.log(`\nAll ${cases.length} passed`);
