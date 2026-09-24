#!/usr/bin/env node
/**
 * Generates the "<NAME>! Wins!" announcements, one per character portrait.
 *
 *   tools/setup-piper.sh              # once: installs Piper and fetches the voice
 *   node tools/build-winner-calls.mjs # writes all 30
 *   node tools/build-winner-calls.mjs op_tropper co_asher   # ...or just these
 *   node tools/vo-studio.mjs          # ...or tune them by ear at http://localhost:5180
 *
 * Name ids to rebuild only those. Worth using whenever a single character changes: Piper's
 * synthesis is not deterministic, so a full run replaces all thirty with fresh takes — different
 * from the ones already approved, and one of them came back 13% shorter.
 *
 * A real recording wins over synthesis, same "your own file wins" idea as sfx-src's own README —
 * one level removed, since a recording is named after the politician's surname (this pipeline only
 * ever knows the portrait id, co_bibi, not "bibi"), so RECORDED_SURNAME below is what bridges the
 * two. Drop one at sfx-src/newvoice/<surname>.<ext> and it replaces that character's synthesised
 * call the next time this runs; there is currently no CC0 pack of Israeli politicians' names being
 * shouted, so every id without a recording still falls back to synthesis.
 *
 * Piper (MIT, rhasspy/piper) rather than macOS `say`: the only voices installed on a stock Mac are
 * the legacy formant synthesisers, and no amount of pitch-shifting makes one sound human because
 * there is no human in it to begin with. Piper's models are neural, trained on real recordings.
 *
 * Every setting — voice, pitch, pace, and how each name is spelled for the engine — lives in
 * tools/winner-calls.json, so the studio and this script always agree on what a call sounds like.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { speak, characterNames, ROOT } from './lib/speak.mjs';

const OUT = join(ROOT, 'client/public/sfx');
const cfg = JSON.parse(readFileSync(join(ROOT, 'tools/winner-calls.json'), 'utf8'));

// Keyed by portrait id rather than surname so a rename anywhere else this id already appears
// (HIDDEN_HEAD_POOL/HEAD_DISPLAY_NAME in client/src/data/characterAssets.ts) has exactly one more
// place to update. Every id currently in HIDDEN_HEAD_POOL has a recording; op_abas/op_tibi are
// retired portraits kept only for characterNames()'s historical id list and never fall through to
// here with a real recording, so they're left on Piper.
const RECORDING_DIR = join(ROOT, 'sfx-src/newvoice');
const RECORDED_SURNAME = {
  co_aryederi: 'deri',
  co_asher: 'asher',
  co_bengvir: 'bengvir',
  co_bibi: 'bibi',
  co_goldknopf: 'goldknopf',
  co_karii: 'karhi',
  co_katz: 'katz',
  co_levin: 'levin',
  co_miriregev: 'regev',
  co_rottman: 'rothman',
  co_saar: 'saar',
  co_smotrich: 'smotrich',
  co_strook: 'strook',
  co_taly: 'gottlieb',
  op_bennet: 'bennet',
  op_bennygantz: 'gantz',
  op_efrat: 'rayten',
  op_gadi: 'eisenkot',
  op_gilad: 'kariv',
  op_keren: 'terner',
  op_lapid: 'lapid',
  op_lazimi: 'lazimi',
  op_liberman: 'lieberman',
  op_merav: 'benari',
  op_tropper: 'trooper',
  op_ronen: 'ronen',
  op_yairgolan: 'golan',
  op_yoaz: 'yoaz',
};

function findRecording(id) {
  const surname = RECORDED_SURNAME[id];
  if (!surname) return null;
  for (const ext of ['opus', 'mp3', 'wav', 'ogg', 'm4a', 'aiff', 'flac']) {
    const path = join(RECORDING_DIR, `${surname}.${ext}`);
    if (existsSync(path)) return path;
  }
  return null;
}

/** Re-encodes a recording to the same mono 48kbps mp3 every cue in the game ships as — the same
 *  afconvert-then-lame recipe build-sfx.sh's own encode() uses, duplicated rather than shared
 *  since this is the only other place in the pipeline that needs it. */
function encodeRecording(path) {
  const dir = mkdtempSync(join(tmpdir(), 'vo-rec-'));
  try {
    const wav = join(dir, 'raw.wav');
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@44100', '-c', '1', path, wav]);
    const mp3 = join(dir, 'out.mp3');
    execFileSync('lame', ['--quiet', '-m', 'm', '-b', '48', '--resample', '44.1', wav, mp3]);
    return readFileSync(mp3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

mkdirSync(OUT, { recursive: true });

const only = new Set(process.argv.slice(2));
const names = characterNames().filter(({ id }) => only.size === 0 || only.has(id));
if (only.size > 0 && names.length !== only.size) {
  const missing = [...only].filter((id) => !names.some((n) => n.id === id));
  console.error(`unknown id(s): ${missing.join(', ')}`);
  process.exit(1);
}
let longest = 0;
let longestName = '';

const failures = [];

for (const { id, name } of names) {
  const recording = findRecording(id);
  let mp3;
  let label;
  if (recording) {
    try {
      mp3 = encodeRecording(recording);
    } catch {
      failures.push({ id, path: recording });
      continue;
    }
    label = `(recorded: ${recording.split('/').pop()})`;
  } else {
    // A name Piper mangles is fixed by respelling it the way it should sound — it takes plain
    // text, so there is no phonetic markup to reach for.
    const spoken = cfg.template.replace('${name}', cfg.pronunciations[name] ?? name);
    mp3 = speak(spoken, cfg);
    label = `"${spoken}"`;
  }
  writeFileSync(join(OUT, `win.${id}.mp3`), mp3);

  const seconds = mp3.length / (48000 / 8);
  if (seconds > longest) [longest, longestName] = [seconds, name];
  process.stdout.write(`  win.${id}.mp3  ${label}  ${seconds.toFixed(2)}s\n`);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} recording(s) failed to decode — left on the previous win.<id>.mp3:`);
  for (const { id, path } of failures) console.error(`  ${id}: ${path}`);
}

// Always the full cast, even on a partial run — this manifest is what the game reads.
writeFileSync(
  join(OUT, '.winner-calls.json'),
  JSON.stringify(characterNames().map((n) => n.id), null, 2) + '\n',
);
console.log(`\n${names.length} announcements — ${cfg.voice}, pitch ${cfg.pitch}, pace ${cfg.lengthScale}`);
console.log(`longest: ${longestName} at ${longest.toFixed(2)}s (the fight reveal holds 5.30s — shared/src/constants.ts's FIGHT_REVEAL_MS)`);
