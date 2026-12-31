const q = new URLSearchParams(location.search), $ = i => document.getElementById(i); $('t').textContent = q.get('title'); $('p').textContent = q.get('text'); $('b').textContent = q.get('again');
const go = () => window.again?.(); $('b').onclick = go; addEventListener('online', go); setInterval(() => navigator.onLine && go(), 15000);
