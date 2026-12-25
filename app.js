const $ = id => document.getElementById(id);
let selected = null, active = false;
const drop = $('drop'), fileInput = $('file');

function log(message) { $('logs').textContent = message; }
function setState(state, percent) {
  $('state').textContent = state.toUpperCase();
  $('progress').style.width = percent + '%';
}
function setFile(file) {
  if (!file) return;
  const ext = file.name.toLowerCase().split('.').pop();
  if (!['html', 'htm', 'zip'].includes(ext)) return log('Format file tidak didukung.');
  if (file.size > 50 * 1024 * 1024) return log('Ukuran file melebihi 50 MB.');
  selected = file;
  $('file-title').textContent = file.name;
  $('file-sub').textContent = (file.size / 1024 / 1024).toFixed(2) + ' MB';
}
fileInput.addEventListener('change', e => setFile(e.target.files[0]));
['dragenter', 'dragover'].forEach(name => drop.addEventListener(name, e => {
  e.preventDefault(); drop.classList.add('over');
}));
['dragleave', 'drop'].forEach(name => drop.addEventListener(name, e => {
  e.preventDefault(); drop.classList.remove('over');
}));
drop.addEventListener('drop', e => setFile(e.dataTransfer.files[0]));

async function poll(id) {
  for (let i = 0; i < 360; i++) {
    await new Promise(resolve => setTimeout(resolve, 5000));
    const response = await fetch('/api/status?id=' + encodeURIComponent(id));
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Gagal memeriksa proses.');
    log(data.log || 'Sedang diproses…');
    setState(data.status || 'queued', data.status === 'completed' ? 100 : Math.min(92, 8 + i * .25));
    if (data.status === 'completed') {
      if (data.conclusion === 'success' && data.runUrl) {
        $('github-run').href = data.runUrl;
        $('github-run').hidden = false;
        log('Selesai. Unduh MP4 dari Artifacts di GitHub Actions.');
        return;
      }
      throw Error('Build gagal. Periksa GitHub Actions.');
    }
  }
  throw Error('Waktu proses habis. Periksa GitHub Actions.');
}

$('build').addEventListener('click', async () => {
  if (active) return;
  if (!selected) return log('Pilih file HTML atau ZIP terlebih dahulu.');
  const duration = Number($('duration').value);
  if (!Number.isInteger(duration) || duration < 1 || duration > 180) return log('Durasi harus 1–180 detik.');
  active = true;
  $('build').disabled = true;
  $('github-run').hidden = true;
  setState('uploading', 5);
  log('Mengunggah file…');
  try {
    const form = new FormData();
    form.append('file', selected);
    form.append('duration', String(duration));
    const response = await fetch('/api/build', { method: 'POST', body: form });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Gagal memulai build.');
    setState('queued', 10);
    log('Menunggu proses render…');
    await poll(data.id);
  } catch (error) {
    log('ERROR: ' + error.message);
    setState('failed', 0);
  } finally {
    active = false;
    $('build').disabled = false;
  }
});
