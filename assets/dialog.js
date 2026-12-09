// The desktop's dialog page: fills the kit's card from what the desktop gives, and tells which button was pressed.
(function () {
  var d = window.nimbiDialog;
  var w = d.what;
  var $ = function (id) { return document.getElementById(id); };
  if (w.dark) document.documentElement.dataset.theme = 'dark';
  $('eyebrow').textContent = w.eyebrow || '';
  if (!w.eyebrow) $('eyebrow').hidden = true;
  $('title').textContent = w.title;
  $('text').textContent = w.text || '';
  if (!w.text) $('text').hidden = true;
  $('detail').textContent = w.detail || '';
  if (!w.detail) $('detail').hidden = true;
  if (!w.text && !w.detail) $('body').hidden = true;
  var acts = $('acts');
  var main = null;
  // as in the kit: the main button on the right, the others before it
  var order = w.buttons.map(function (_, i) { return i; }).filter(function (i) { return i !== w.defaultId; });
  if (w.defaultId !== undefined) order.push(w.defaultId);
  order.forEach(function (i) {
    var b = w.buttons[i];
    var e = document.createElement('button');
    e.type = 'button';
    e.className = 'btn ' + (b.kind || (i === w.defaultId ? 'primary' : 'ghost'));
    e.textContent = b.label;
    if (i === w.defaultId) {
      var k = document.createElement('span');
      k.className = 'kbd';
      k.textContent = 'Enter';
      e.append(k);
      main = e;
    } else if (i === w.cancelId) {
      var k2 = document.createElement('span');
      k2.className = 'kbd';
      k2.textContent = 'Esc';
      e.append(k2);
    }
    e.addEventListener('click', function () { d.pick(i); });
    acts.append(e);
  });
  $('x').addEventListener('click', function () { d.pick(w.cancelId); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') d.pick(w.cancelId);
    else if (e.key === 'Enter' && w.defaultId !== undefined && document.activeElement && document.activeElement.tagName !== 'BUTTON') d.pick(w.defaultId);
  });
  if (main) main.focus();
  var tell = function () { d.size($('dlg').getBoundingClientRect().height); };
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(tell); else tell();
})();
