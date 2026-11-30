@echo off
rem Liberty: opens the launcher (Python 3 needed; no console window).
where pythonw >nul 2>nul || (echo Liberty needs Python 3: https://www.python.org/downloads/ & pause & exit /b 1)
start "" pythonw -I "%~dp0launcher\server.py"
