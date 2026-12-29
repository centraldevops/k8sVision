; O K8sVision guarda dados na pasta "dados" dentro da pasta de instalação (histórico de eventos).
; Ao atualizar, o instalador apaga a versão antiga: aqui ele apaga tudo menos essa pasta,
; para o histórico continuar. Ao desinstalar, apaga tudo, como antes.
!macro customRemoveFiles
  SetOutPath $TEMP
  ${if} ${isUpdated}
    FindFirst $R1 $R2 "$INSTDIR\*.*"
    kv_loop:
      StrCmp $R2 "" kv_done
      StrCmp $R2 "." kv_next
      StrCmp $R2 ".." kv_next
      StrCmp $R2 "dados" kv_next
      IfFileExists "$INSTDIR\$R2\*.*" 0 kv_file
        RMDir /r "$INSTDIR\$R2"
        Goto kv_next
      kv_file:
        Delete "$INSTDIR\$R2"
    kv_next:
      FindNext $R1 $R2
      Goto kv_loop
    kv_done:
    FindClose $R1
  ${else}
    RMDir /r $INSTDIR
  ${endif}
!macroend
