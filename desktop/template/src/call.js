const $ = i => document.getElementById(i);
small.data().then(d => { if (!d) return; $('t').textContent = d.title; $('n').textContent = d.name || d.number; $('p').textContent = d.name && d.name !== d.number ? d.number : ''; $('y').textContent = d.answer; $('x').textContent = d.decline });
$('y').onclick = () => small.send('answer'); $('x').onclick = () => small.send('decline');
