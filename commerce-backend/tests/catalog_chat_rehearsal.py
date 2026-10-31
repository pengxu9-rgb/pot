"""Synthetic catalog bridge for the actual JS conversation and Python resolver.

JSON input/output only. No credentials, external IO, physical-copy assertions or
public-display rights. Keep the Japanese names untranslated in the fixture.
"""
import json
import socket
import sqlite3
import sys
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'catalog-backend'))
from pokemon_index import core, collector_journey
assert Path(core.__file__).resolve().is_relative_to(Path(__file__).resolve().parents[2]/'catalog-backend')


def catalog():
    db=sqlite3.connect(':memory:');db.row_factory=sqlite3.Row;core.init_db(db)
    rows=[('en','BASE1','004/102','normal','Charizard',6),
          ('ja','BASE1','058/102','normal','ピカチュウ',25),
          ('en','BASE1','058/102','normal','Pikachu',25),
          ('ja','SV4A','348/190','holo','ピカチュウ',25),
          ('ja','SV4A','349/190','holo','リザードンex',6),
          ('ja','SV4A','349/190','normal','リザードンex',6),
          ('en','SV4A','349/190','holo','Charizard ex',6),
          ('en','BASE1','010/102','normal','Mew',151),
          ('ja','SV4A','350/190','holo','ミュウツー',150),
          ('en','SV4A','350/190','holo','Mewtwo',150),
          ('en','MEW','001/165','normal','Bulbasaur',1),
          ('ja','S12A','013/172','holo','リザードンV',6)]
    for lang,code,number,variant,name,dex in rows:
        core.import_cards(db,[dict(language=lang,set_code=code,collector_number=number,
            variant=variant,name=name,provenance='synthetic:chat-replay',
            rights_reference='synthetic:no-display',match_eligible=True)])
        # Like the real source, exact Japanese SV4A ex targets have no native
        # dex fact. This fixture has no qualified source-name derivation, so
        # English retrieval must remain unavailable until real evidence exists.
        if not (lang=='ja' and code=='SV4A' and number=='349/190'):
            db.execute('INSERT INTO card_facet VALUES (?,?,?,?,?)',
                (core.card_id(lang,code,number,variant),'dex_id',str(dex),
                 'synthetic:chat-replay','synthetic:no-display'))
    return db


def main():
    def deny(*_a,**_kw):raise AssertionError('offline catalog bridge prohibits network')
    with patch.object(socket.socket,'connect',deny),patch.object(socket,'getaddrinfo',deny):
        request=json.load(sys.stdin)
        db=catalog()
        try:
            if request.get('stale_target'):
                cid='ja:SV4A:349/190:holo'
                db.execute('UPDATE card SET name=? WHERE card_id=?',('ピカチュウex',cid))
                db.execute('INSERT INTO card_facet VALUES (?,?,?,?,?)',(cid,'dex_id','6','stale-source','stale-rights'))
            try:
                if request['operation']=='replay':result=collector_journey.replay(db,request['request'])
                elif request['operation']=='search':result=core.catalog_search_internal(db,request['query'],limit=12,**request.get('query_params',{}))
                else:raise ValueError('unsupported offline operation')
            except ValueError as error:result={'error':str(error)}
            print(json.dumps(result,ensure_ascii=False))
        finally:db.close()


if __name__=='__main__':main()
