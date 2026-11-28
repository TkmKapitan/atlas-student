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

; Installed anywhere but the user's own folder (a folder straight on C:\, a second drive), it would inherit
; "every signed-in account may change this" from the drive — and another account could change the
; core the student runs. So the folder is the student's, SYSTEM's and the administrators', only.
!macro customInstall
  ReadEnvStr $1 USERDOMAIN
  ReadEnvStr $2 USERNAME
  nsExec::Exec '"$SYSDIR\icacls.exe" "$INSTDIR" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F "$1\$2":(OI)(CI)F'
  Pop $0
!macroend

!macro customUnInit
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM atlas-core.exe'
  Pop $0
!macroend
