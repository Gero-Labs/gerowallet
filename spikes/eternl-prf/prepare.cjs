// Only this preparation stage reads the provided file, for format and pinning.
// It does not write the file into the build or inspect its encrypted contents.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, bundle } = require('./build.cjs');
const input = process.argv[2];
if (!input || fs.statSync(input).size > 4194304) throw Error('Choose the approved disposable export');
const encrypted = fs.readFileSync(input);
check(encrypted);
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gero-prf-'));
const profile = path.join(base, 'profile');
const results = path.join(base, 'results');
for (const dir of [profile, results, path.join(profile, 'Default')]) fs.mkdirSync(dir);
const geroDev = process.argv[3] === '--gero-dev';
const app = bundle(base, encrypted, false, false, true, geroDev);
encrypted.fill(0);
const prefs = {
  credentials_enable_service: false,
  profile: { password_manager_enabled: false },
  autofill: { profile_enabled: false, credit_card_enabled: false },
  download: { default_directory: results, prompt_for_download: false },
  browser: { check_default_browser: false },
};
fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify(prefs), { flag: 'wx' });
console.log(JSON.stringify({ base, id: app.id, geroDev }));
