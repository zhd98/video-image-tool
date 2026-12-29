const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function handle(res) {
  let payload = {};
  try {
    payload = await res.json();
  } catch {
    payload = {};
  }
  if (!res.ok) {
    const err = new Error(payload.error || `请求失败（HTTP ${res.status}）`);
    err.status = res.status;
    err.payload = payload;
    throw err;
  }
  return payload;
}

export function get(path) {
  return fetch(path, { headers: { Accept: 'application/json' } }).then(handle);
}

export function post(path, body) {
  return fetch(path, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body == null ? {} : body),
  }).then(handle);
}
