!macro customInstall
  SetOutPath "$INSTDIR"
  CreateShortCut "$SMPROGRAMS\BotMeld SSH.lnk" "$INSTDIR\Connect.cmd" "" "$INSTDIR\BotMeld.exe" 0
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\BotMeld SSH.lnk"
!macroend
