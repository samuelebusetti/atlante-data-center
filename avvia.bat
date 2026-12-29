@echo off
cd /d "%~dp0"
set PYTHON=py
where py >nul 2>nul || set PYTHON=python
%PYTHON% scripts\avvia.py
if errorlevel 1 pause
