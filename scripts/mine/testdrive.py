# mine: drives the hidden test copy from Python: `from testdrive import *` with scripts/mine on sys.path.
import base64, json, os, socket, time
SOCK=os.path.expanduser('~/cubit-test/data/ArdiaControl.sock')
def call(method, **params):
    s=socket.socket(socket.AF_UNIX); s.settimeout(15); s.connect(SOCK)
    s.sendall((json.dumps({"id":1,"method":method,"params":params})+"\n").encode())
    buf=b''
    while not buf.endswith(b'\n'):
        part=s.recv(1<<20)
        if not part: break
        buf+=part
    s.close(); r=json.loads(buf)
    if 'error' in r: print('ERR',method,r['error'])
    return r.get('result')
def tabs():
    r=call('tabs.list'); return r if isinstance(r,list) else r['tabs']
def act(*actions): return call('input',window=tabs()[0]['window'],actions=list(actions))
