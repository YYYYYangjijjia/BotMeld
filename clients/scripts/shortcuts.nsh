; Show the directory page directly, keeping the existing per-user install.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; NSIS removes the whole installation directory on uninstall. Never adopt
; an unrelated non-empty folder, including when /D is used in silent mode.
!macro customHeader
  !ifndef BUILD_UNINSTALLER
    Function .onVerifyInstDir
      StrCpy $1 "$INSTDIR"
      ${IfNot} ${Silent}
        ; Match the directory page's instFilesPre in assistedInstaller.nsh.
        ${StrContains} $0 "${APP_FILENAME}" $1
        ${If} $0 == ""
          StrCpy $1 "$1\${APP_FILENAME}"
        ${EndIf}
      ${EndIf}
      ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${If} $1 != $0
      ${AndIf} ${FileExists} "$1\*.*"
        System::Call 'shlwapi::PathIsDirectoryEmptyW(w r1)i.r2'
        ${If} $2 == 0
          Abort
        ${EndIf}
      ${EndIf}
    FunctionEnd
  !endif
!macroend

!macro customInit
  ${If} ${Silent}
    Call .onVerifyInstDir
  ${EndIf}
!macroend

!macro customInstall
  SetOutPath "$INSTDIR"
  CreateShortCut "$SMPROGRAMS\BotMeld SSH.lnk" "$INSTDIR\Connect.cmd" "" "$INSTDIR\BotMeld.exe" 0
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\BotMeld SSH.lnk"
!macroend
