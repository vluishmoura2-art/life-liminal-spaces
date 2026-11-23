import { Game } from '@/core/Game';

Game.create().catch((err: unknown) => {
  console.error(err);
  document.body.style.color = '#eee';
  document.body.style.font = '16px monospace';
  document.body.textContent = `Erro ao iniciar: ${String(err)}`;
});
