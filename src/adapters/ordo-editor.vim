" Only loaded by the ORDO Vim window. Write events atomically; never write the buffer here.
if empty($ORDO_EDITOR_BRIDGE)
  finish
endif

function! s:Event(kind, payload) abort
  let l:base = substitute($ORDO_EDITOR_BRIDGE, '\\', '/', 'g')
  let l:path = l:base . '/' . a:kind . '.json'
  let a:payload.nonce = reltimestr(reltime())
  call writefile([json_encode(a:payload)], l:path . '.tmp', 'b')
  if rename(l:path . '.tmp', l:path) != 0
    throw '无法交还到 ORDO。'
  endif
endfunction

function! s:NativePath(path) abort
  if has('win32unix') && executable('cygpath')
    let l:native = system('cygpath -aw -- ' . shellescape(a:path))
    if !v:shell_error
      return substitute(l:native, '[\r\n]\+$', '', '')
    endif
  endif
  return a:path
endfunction

function! s:Attach() abort
  let l:path = expand('%:p')
  if empty(l:path) || &buftype !=# ''
    echo '请从有文件名的缓冲区选择代码。'
    return
  endif
  let l:first = getpos("'<")
  let l:last = getpos("'>")
  let l:mode = visualmode()
  let l:region = getregion(l:first, l:last, {'type': l:mode, 'exclusive': &selection ==# 'exclusive'})
  let l:text = join(l:region, "\n")
  if empty(l:text) || strlen(l:text) > 32768 || len(l:region) > 200
    echo '请选择一段非空代码（不超过 200 行、32 KB）。'
    return
  endif
  try
    call s:Event('selection', {'path': s:NativePath(l:path), 'first': l:first[1], 'last': l:first[1] + len(l:region) - 1, 'text': l:text, 'modified': &modified})
    echo '选区已附到 ORDO 草稿；未发送。'
  catch
    echoerr '无法交还到 ORDO：' . v:exception
  endtry
endfunction

augroup OrdoEditorBridge
  autocmd!
  autocmd BufWritePost * call s:Event('saved', {'path': s:NativePath(expand('<afile>:p'))})
augroup END
xnoremap <silent> \oa :<C-u>call <SID>Attach()<CR>gv
