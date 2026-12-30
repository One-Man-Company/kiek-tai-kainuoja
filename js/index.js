(function () {
  const q = new URLSearchParams(location.search);
  const roomParam = GP.cleanRoom(q.get('room') || '');
  if (roomParam.length === 4) {
    location.replace('play.html?room=' + encodeURIComponent(roomParam));
    return;
  }

  const input = document.getElementById('roomInput');
  const err = document.getElementById('joinError');
  const form = document.getElementById('joinForm');

  const setError = (msg) => { err.textContent = msg || ''; };
  input.addEventListener('input', () => {
    input.value = GP.cleanRoom(input.value);
    setError('');
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const room = GP.cleanRoom(input.value);
    input.value = room;
    if (room.length !== 4) {
      setError('Įvesk 4 simbolių kambario kodą, pvz. K7QX.');
      input.focus();
      return;
    }
    location.href = 'play.html?room=' + encodeURIComponent(room);
  });

  document.getElementById('scrollJoin').addEventListener('click', () => {
    document.getElementById('joinCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => input.focus(), 380);
  });
})();
