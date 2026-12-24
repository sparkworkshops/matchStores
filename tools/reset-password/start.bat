@echo off
title Matcha password reset
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it from https://nodejs.org then open this again.
  pause
  exit /b
)
node "%~dp0reset.mjs"
pause
