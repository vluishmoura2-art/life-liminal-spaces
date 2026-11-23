@echo off
rem Mantem o jogo sempre disponivel em http://localhost:5173/
rem - Se a porta 5173 ja estiver em uso (outro servidor do jogo), espera e tenta de novo.
rem - Se o servidor cair ou for fechado, sobe de novo em ~10 s.
rem Para parar: feche esta janela.
title LIFE LIMINAL SPACES - servidor sempre ligado (localhost:5173)
cd /d "%~dp0.."
:loop
call npm run dev -- --port 5173 --strictPort
echo.
echo [%time%] Porta 5173 ocupada ou servidor encerrado. Tentando de novo em 10 s...
timeout /t 10 /nobreak >nul
goto loop
