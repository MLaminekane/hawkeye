// Before the first paint. A separate file, because the page forbids inline scripts.
const saved = localStorage.getItem('hawkeye-theme');
const light = saved ? saved === 'light' : matchMedia('(prefers-color-scheme: light)').matches;
if (light) document.documentElement.classList.replace('dark', 'light');
