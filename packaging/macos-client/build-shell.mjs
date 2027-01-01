// The bundled settings shell must work before either Pi Web server can reply.
// Copy the exact Pi Web theme and Settings control rules, without Tailwind or
// server assets. If a selector moves, fail the package rather than ship drift.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('./shell/', import.meta.url));
const app = fileURLToPath(new URL('../../app/', import.meta.url));
const icon = fileURLToPath(new URL('../../public/icons/icon-192.png', import.meta.url));
const globals = readFileSync(join(app, 'globals.css'), 'utf8');
const settings = readFileSync(join(app, 'settings.css'), 'utf8');
const out = process.argv[2];

function rules(css, first, end) {
  const from = css.indexOf(first);
  const to = css.indexOf(end, from + first.length);
  if (from < 0 || to < 0) throw new Error(`Missing desktop shell CSS: ${first} to ${end}`);
  return css.slice(from, to).trim();
}

const shared = [
  rules(globals, ':root,\n[data-theme="light"] {', '@media (display-mode: standalone)'),
  rules(globals, ':root {\n  --font-ui-default:', 'pre, code {'),
  rules(settings, '.config-add-source-input {', '.config-add-source-input.is-multiline {'),
  rules(settings, '.config-button {', '.config-button-primary.is-success {'),
];
mkdirSync(out, { recursive: true });
for (const file of ['index.html', 'shell.js', 'shell.css']) copyFileSync(join(source, file), join(out, file));
copyFileSync(icon, join(out, 'pi-web.png'));
writeFileSync(join(out, 'pi-web.css'), shared.join('\n\n') + '\n');
