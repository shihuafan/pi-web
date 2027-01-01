// Runs only inside the bundled file document, never in server content.
const byId = (id) => document.getElementById(id);
const shell = byId('shell');
const settings = byId('settings');
const editor = byId('server-editor');
const address = byId('address');
const alias = byId('alias');
const pencil = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M4 16v4h4L20 8l-4-4L4 16Zm10-10 4 4"/></svg>';
const trash = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16m-10-3h4m4 3-1 13H7L6 7m4 4v5m4-5v5"/></svg>';
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
let theme = '';
let page;

function post(action, values = {}) {
  window.webkit.messageHandlers.desktopShell.postMessage({ action, ...values });
}

function setTheme() {
  const root = document.documentElement;
  root.classList.remove('dark');
  root.dataset.theme = theme || (systemTheme.matches ? 'dark' : 'light');
  root.classList.toggle('dark', getComputedStyle(root).colorScheme === 'dark');
}

systemTheme.addEventListener('change', setTheme);
setTheme();
window.setDesktopTheme = (value) => { theme = value; setTheme(); };

function label(id, text) { byId(id).textContent = text || ''; }
function message(id, text) {
  label(id, text);
  byId(id).hidden = !text;
}
function addressError(text) {
  message('address-error', text);
  address.setAttribute('aria-invalid', String(Boolean(text)));
}
function selectStyle(button, selected) {
  if (selected) button.setAttribute('aria-current', 'true');
  else button.removeAttribute('aria-current');
}

function profileAction(icon, label, name, action, id) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `config-button config-button-small config-button-ghost profile-action ${action}`;
  button.title = label;
  button.setAttribute('aria-label', `${label}: ${name}`);
  button.innerHTML = icon; // Only the bundled SVG constants.
  button.addEventListener('click', () => post(action, { id }));
  return button;
}

function renderList(next) {
  const list = byId('source-list');
  for (const row of [...list.children].slice(1)) row.remove();
  label('local', next.local);
  selectStyle(byId('local'), next.selected === 'local');
  const power = byId('local-power');
  power.textContent = next.power.label;
  power.dataset.action = next.power.action || '';
  power.disabled = !next.power.action;
  for (const { id, address: url, name } of next.profiles) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = byId('local').className;
    button.textContent = name;
    button.title = url;
    selectStyle(button, id === next.selected);
    button.addEventListener('click', () => post('remote', { id }));
    const actions = document.createElement('span');
    actions.className = 'profile-actions';
    actions.append(profileAction(pencil, next.editAlias, name, 'editAlias', id),
                   profileAction(trash, next.removeRemote, name, 'removeRemote', id));
    row.append(button, actions);
    list.append(row);
  }
  message('local-error', next.localError);
}

function noticeButton(id, button) {
  const el = byId(id);
  el.hidden = !button;
  el.textContent = button?.label || '';
  el.dataset.action = button?.action || '';
  if (id === 'primary') {
    el.classList.toggle('config-button-primary', !button?.danger);
    el.classList.toggle('config-button-danger', Boolean(button?.danger));
  }
}

window.showDesktopPage = (next) => {
  const openingList = page?.kind !== 'sources' && next.kind === 'sources';
  page = next;
  if (next.language) document.documentElement.lang = next.language;
  const chrome = next.kind === 'chrome';
  byId('window-toolbar').hidden = !chrome;
  document.body.classList.toggle('window-chrome', chrome);
  document.body.classList.toggle('in-sidebar', chrome && next.sidebar);
  document.body.classList.toggle('overlay', Boolean(next.overlay));
  document.body.classList.toggle('welcome', next.kind === 'welcome');
  document.body.classList.toggle('connecting', next.kind === 'connecting');
  byId('welcome-icon').hidden = next.kind !== 'welcome';
  shell.hidden = chrome || next.kind === 'hidden';
  if (chrome) {
    const toggle = byId('toggle-sources');
    toggle.title = next.title;
    toggle.setAttribute('aria-label', next.title);
    toggle.setAttribute('aria-expanded', String(next.expanded));
  }
  if (shell.hidden) return;
  label('title', next.title);
  settings.hidden = next.kind !== 'sources';
  editor.hidden = next.kind !== 'editor';
  byId('page-heading').hidden = !settings.hidden;
  byId('notice').hidden = !settings.hidden || !editor.hidden;
  if (!settings.hidden) {
    renderList(next);
    label('add-remote-label', next.addRemote);
    label('local-log', next.log);
    byId('local-log').hidden = !next.log;
    if (openingList) byId('source-list').querySelector('[aria-current]')?.focus();
  } else if (!editor.hidden) {
    label('address-label', next.addressLabel);
    label('alias-label', next.aliasLabel);
    label('submit-editor', next.submit);
    label('cancel-editor', next.cancel);
    byId('address-row').hidden = next.rename;
    address.value = next.address;
    address.placeholder = next.placeholder;
    alias.value = next.alias;
    addressError(next.addressError);
    (next.rename ? alias : address).focus();
  } else {
    message('detail', next.detail);
    noticeButton('primary', next.primary);
    noticeButton('secondary', next.secondary);
    byId('notice').querySelector('footer').hidden = !next.primary && !next.secondary;
    byId('title').focus();
  }
};

editor.addEventListener('submit', (event) => {
  event.preventDefault();
  if (page?.kind === 'editor') post('saveEditor', { address: address.value, alias: alias.value });
});
byId('add-remote').addEventListener('click', () => post('addRemote'));
byId('toggle-sources').addEventListener('click', () => post('toggleSources'));
address.addEventListener('input', () => addressError(''));

shell.addEventListener('click', (event) => {
  const action = event.target.closest('button')?.dataset.action;
  if (action) post(action);
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing) return;
  if (page?.kind === 'sources') post('closeSources');
  if (page?.kind === 'editor') post('cancelEditor');
  if (page?.kind === 'confirm') post('dismiss');
});
