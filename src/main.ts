import './app.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { pwaInstall } from './core/pwaInstall.svelte';

pwaInstall.init();

// Resolve seamless .ai lattice URLs against document.baseURI so Safari/Chrome never mis-resolve
// relative url() inside bundled dist/assets/index-*.css as /assets/assets/... (404)!
const base = document.baseURI;
document.documentElement.style.setProperty(
  '--bg-lattice-light',
  `url("${new URL('./assets/lattice-light.webp', base).href}")`,
);
document.documentElement.style.setProperty(
  '--bg-lattice-dark',
  `url("${new URL('./assets/lattice-dark.webp', base).href}")`,
);

const target = document.getElementById('app');
if (!target) {
  throw new Error('Missing #app mount root');
}
target.replaceChildren();

mount(App, { target });
