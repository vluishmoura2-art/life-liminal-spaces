/** Ponte exposta pelo preload do Electron (só existe na versão .exe). */
interface Window {
  desktop?: { quit(): void };
}
