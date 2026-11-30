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

; Only a folder inside the student's own profile. Anywhere else (a folder straight on C:\, a second
; drive, one another account made first) inherits or keeps "other accounts may change this" — and
; another account could change the core the student runs. Re-writing the folder's permissions can
; fail quietly or leave another owner in place; a folder that is the student's to begin with cannot.
; The default, %LOCALAPPDATA%\Programs\ATLAS, is one. Elsewhere, Next stays greyed out.
Function .onVerifyInstDir
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  ; A ".." would let C:\Users\Alice\..\..\ProgramData pass the prefix check below while Windows
  ; puts the program outside the profile; a "/" is a second way to write a separator. The folder
  ; does not exist yet, so it cannot be resolved on disk (GetFullPathName would come back empty):
  ; refuse both outright, character by character, since NSIS has no substring search built in.
  StrLen $R1 $INSTDIR
  StrCpy $R2 0
  atlas_scan:
    IntCmp $R2 $R1 atlas_prefix atlas_char atlas_prefix
    atlas_char:
      StrCpy $R3 $INSTDIR 1 $R2
      StrCmp $R3 "/" atlas_outside
      StrCpy $R3 $INSTDIR 3 $R2
      StrCmp $R3 "\.." atlas_outside
      IntOp $R2 $R2 + 1
      Goto atlas_scan
  atlas_prefix:
  StrLen $R0 $PROFILE
  StrCpy $R1 $INSTDIR $R0
  StrCmp $R1 $PROFILE 0 atlas_outside
  ; The next character must start a sub-folder: C:\Users\Al is not inside C:\Users\Alice.
  StrCpy $R2 $INSTDIR 1 $R0
  StrCmp $R2 "\" atlas_inside atlas_outside
  atlas_outside:
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
    Abort
  atlas_inside:
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
FunctionEnd

!macro customUnInit
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM atlas-core.exe'
  Pop $0
!macroend
