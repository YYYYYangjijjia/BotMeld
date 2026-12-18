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

; SSH is now a connection method in the main app. A v0.2.3 upgrade may
; leave the old shortcut in use briefly while Explorer refreshes it.
!macro removeLegacyLauncher
  Push $0
  StrCpy $0 8
  ${While} $0 > 0
    ClearErrors
    Delete "$SMPROGRAMS\BotMeld SSH.lnk"
    ${IfNot} ${FileExists} "$SMPROGRAMS\BotMeld SSH.lnk"
      ${Break}
    ${EndIf}
    Sleep 250
    IntOp $0 $0 - 1
  ${EndWhile}
  Pop $0
!macroend

!macro customInstall
  !insertmacro removeLegacyLauncher
!macroend

!macro customUnInstall
  !insertmacro removeLegacyLauncher
!macroend
