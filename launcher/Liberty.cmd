@echo off
rem Starts the Liberty launcher without a console window.
where pythonw >nul 2>nul && (start "" pythonw "%~dp0liberty_launcher.py") || (start "" pyw "%~dp0liberty_launcher.py")
