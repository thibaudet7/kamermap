#!/usr/bin/env python3
"""Régénère le dictionnaire anglais dans index.html (web) et lib/i18n_data.dart (mobile) à partir de fr_en.py.
Usage : python3 i18n/build.py <index.html> <lib/i18n_data.dart>"""
import sys,json,os,importlib.util,re
here=os.path.dirname(os.path.abspath(__file__))
spec=importlib.util.spec_from_file_location('d',os.path.join(here,'fr_en.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
D={k:v for k,v in m.D.items() if k!=v or '{}' in k}
web,dart=sys.argv[1],sys.argv[2]
s=open(web,encoding='utf-8').read()
blk='/*I18N*/'+json.dumps(D,ensure_ascii=False,separators=(',',':'))+'/*/I18N*/'
s,n=re.subn(r'/\*I18N\*/.*?/\*/I18N\*/',lambda _:blk,s,flags=re.S)
assert n==1,'marqueur /*I18N*/ introuvable dans index.html'
open(web,'w',encoding='utf-8').write(s)
def q(x): return "'"+x.replace('\\','\\\\').replace("'","\\'").replace('$','\\$').replace('\n','\\n')+"'"
lines=['// Fichier généré par i18n/build.py — ne pas modifier à la main.','// ignore_for_file: lines_longer_than_80_chars','',
       'const Map<String, String> kI18nEn = {']+[f'  {q(k)}: {q(v)},' for k,v in D.items()]+['};','']
open(dart,'w',encoding='utf-8').write('\n'.join(lines))
print(len(D),'entrées')
