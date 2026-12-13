import { avatar } from '/icons.js';

const usersEl = document.getElementById('users');
const err = document.getElementById('err');
const go = document.getElementById('go');

const { users } = await fetch('/api/users').then((r) => r.json());

function updateButton() {
  const name = document.querySelector('input[name="user"]:checked')?.value;
  go.textContent = name ? `Los geht’s, ${name}` : 'Los geht’s';
}

users.forEach((name, i) => {
  const label = document.createElement('label');
  label.className = 'user-tile';
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'user';
  input.value = name;
  input.required = true;
  if (i === 0) input.checked = true;
  input.addEventListener('change', updateButton);
  const pic = document.createElement('span');
  pic.innerHTML = avatar(name, users, 52);
  const text = document.createElement('span');
  text.className = 'user-name';
  text.textContent = name;
  label.append(input, pic, text);
  usersEl.append(label);
});
updateButton();

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err.textContent = '';
  const user = document.querySelector('input[name="user"]:checked')?.value;
  const password = document.getElementById('pw').value;
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user, password }),
  });
  if (res.ok) location.href = '/';
  else err.textContent = (await res.json().catch(() => ({}))).error || 'Anmelden hat nicht geklappt.';
});
