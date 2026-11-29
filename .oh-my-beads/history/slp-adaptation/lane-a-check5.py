import re,subprocess,sys
spec=open('/home/nhatsang/Working/Code/OhMyBeads/.oh-my-beads/plans/slp-adaptation.md').read()
w=spec[spec.index('# Appendix W: FROZEN'):spec.index('# Appendix O:')]
# W2 labels
labels=set(re.findall(r'`\[([A-Z][A-Z_ -]+?)\](?: |`)',w))
labels|=set(re.findall(r'`Re: \[(FILE CONFLICT)\]',w))
keys=set(re.findall(r'`([A-Z][A-Za-z-]*):[ `]',w))
keys|=set(re.findall(r'`([A-Z][A-Za-z-]*):',w))
keys|=set(re.findall(r'^([A-Z][A-Za-z-]*):',w,re.M))
print('W labels:',sorted(labels))
print('W keys:',sorted(keys))
files=subprocess.check_output(['git','diff','--name-only','feat/slp-workflow','HEAD'],text=True).split()
bad=False
for f in files:
    t=open(f).read()
    # labels used as subjects
    for m in re.finditer(r'\[([A-Z][A-Z_ -]+?)\](?= <|\b)',t):
        lab=m.group(1)
        if lab in labels: continue
        # only flag subj-like: inside subj= or backticks followed by <id>/<slug>
        ctx=t[max(0,m.start()-8):m.end()+6]
        if re.search(r'subj="\['+re.escape(lab)+r'\]',ctx+t[m.start()-8:m.end()+6]) or re.search(r'\['+re.escape(lab)+r'\] <',t[m.start():m.end()+6]):
            print('LABEL not in W2:',f,lab); bad=True
    # fields inside handback blocks and msg bodies
    for blk in re.finditer(r'HANDBACK: [A-Za-z]+ [A-Z_|]+\n(.*?)```',t,re.S):
        for k in re.findall(r'^([A-Z][A-Za-z-]*):',blk.group(1),re.M):
            if k not in keys: print('HANDBACK key not in W:',f,k); bad=True
    for body in re.finditer(r'body="(.*?)",?\n',t):
        for k in re.findall(r'(?:^|\\n)([A-Z][A-Za-z-]*):',body.group(1)):
            if k not in keys: print('msg key not in W:',f,k); bad=True
    # inline backticked other-result fields
    for k in re.findall(r'`([A-Z][A-Za-z-]*):`',t):
        if k not in keys: print('inline key not in W:',f,k); bad=True
print('files checked:',len(files)); print('RESULT','FAIL' if bad else 'OK')
