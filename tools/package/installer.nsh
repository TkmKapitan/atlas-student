; ATLAS's own additions to the installer electron-builder makes.
;
; The core runs on after the window closes (the phone talks to it, and it pushes the backup), so
; an update or an uninstall would find its files in use. It runs as atlas-core.exe for exactly
; this reason: it can be stopped by name without touching any other Node on the machine. SQLite
; writes through a journal, so stopping it mid-write loses nothing that was committed.

!macro customInit
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM atlas-core.exe'
  Pop $0
!macroend

!macro customUnInit
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM atlas-core.exe'
  Pop $0
!macroend
