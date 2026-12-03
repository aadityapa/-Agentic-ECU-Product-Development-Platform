@echo off
rem Pushes this folder to GitHub. Secrets (backend\.env), project data, the
rem knowledge base and S32DS_Projects are left out by .gitignore.
cd /d "%~dp0"
where git >nul 2>nul || (echo Git is not installed. Install it from https://git-scm.com and run this again. & pause & exit /b 1)
if not exist .git git init -b main
git remote remove origin >nul 2>nul
git remote add origin https://github.com/aadityapa/-Agentic-ECU-Product-Development-Platform.git
git add -A
echo.
echo ---- Files that must NOT be listed below: .env, projects, S32DS_Projects ----
git status --short | findstr /i ".env projects/ S32DS_Projects/"
echo ---- (nothing between the lines means it is safe) ----
echo.
pause
git commit -m "KARNEX AI Studio: agentic ECU product development platform" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_016RbkLERFgJdvasXqNQiP5Z"
git push -u origin main
pause
