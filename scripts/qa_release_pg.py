import os,sys,tempfile,secrets,socket,subprocess as sp,time
from pathlib import Path
import psycopg
bin=Path(r'C:\Program Files\PostgreSQL\16\bin')
Path('.qa-runtime').mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(dir='.qa-runtime') as tmp:
    root=Path(tmp).resolve()
    with socket.socket() as s:
        s.bind(('127.0.0.1',0))
        port=str(s.getsockname()[1])
    os.environ['SANMARTIN_QA_LOAD']='1'
    os.environ['DJANGO_SECRET_KEY']=secrets.token_hex(48)
    pw=secrets.token_hex(24)
    env=dict(os.environ,POSTGRES_HOST='127.0.0.1',POSTGRES_PORT=port,POSTGRES_DB='qa',POSTGRES_USER='runner',POSTGRES_PASSWORD=pw,PGPASSWORD=pw,PGHOST='127.0.0.1',PGUSER='runner',PGPORT=port,DJANGO_SETTINGS_MODULE='config.qa_postgres_settings')
    (root/'pw').write_text(pw+'\n')
    def run(name,*args):
        sp.run([bin/(name+'.exe'),*args],env=env,check=True,stdout=sp.DEVNULL)
    run('initdb','-D',root/'db','-U','runner','--auth=scram-sha-256','--pwfile='+str(root/'pw'),'-E','UTF8','--locale=C')
    def ctl(*args): run('pg_ctl','-D',root/'db','-w',*args)
    ctl('start','-l',root/'pg.log','-o','-h 127.0.0.1 -p '+port)
    try:
        def manage(*args):
            sp.run([sys.executable,'manage.py',*args],cwd='backend',env=env,check=True,stdout=None if args[0]=="test" else sp.DEVNULL)
        def conn(db):
            return psycopg.connect(dbname=db,host='127.0.0.1',port=port,user='runner',password=pw)
        run('createdb','qa')
        manage('migrate','catalog','0004','--noinput')
        with conn('qa') as c:
            c.execute("insert into categories(name,slug,sort_order,is_active,created_at,updated_at) values ('QA','qa',1,true,now(),now())")
            c.execute("""insert into products(slug,category_id,name,description,ingredients,price,image_url,badge,is_available,is_active,is_deleted,created_at,updated_at)
            select 'qa-'||i,(select id from categories where slug='qa'),'QA '||i,'','[]',i,'','',true,true,false,now(),now() from generate_series(1,10000) as i""")
        def snapshot(db):
            with conn(db) as c:
                return [c.execute("select count(*), md5(string_agg((to_jsonb(t)-'client_uuid')::text,',' order by id)) from "+table+" t").fetchone() for table in ('products','categories','modifiers')]
        before=snapshot('qa')
        run('pg_dump','-Fc','-f',root/'before.dump','qa')
        run('createdb','restoreqa')
        run('pg_restore','--exit-on-error','-d','restoreqa',root/'before.dump')
        assert snapshot('restoreqa')==before
        print('Restore OK', [x[0] for x in before])
        start=time.monotonic()
        manage('migrate','catalog','0005','--noinput')
        print('Migration seconds incl Django',round(time.monotonic()-start,2))
        manage('migrate','catalog','0005','--noinput')
        assert snapshot('qa')==before
        print('Migration twice, contents identical')
        manage('migrate','--noinput')
        manage('migrate','--check')
        if not os.environ.get('QA_BROWSER_ONLY'):
            manage('test','apps.catalog','apps.sales','--noinput')
        with conn('qa') as c:
            c.execute(psycopg.sql.SQL('CREATE ROLE qa_browser LOGIN CREATEDB PASSWORD {}').format(psycopg.sql.Literal(pw)))
        env.update(POSTGRES_USER='qa_browser',SANMARTIN_QA_EPHEMERAL_PG='1',SANMARTIN_QA_CONTINUOUS='1')
        sp.run([sys.executable,'-u','scripts/qa_browser.py'],env=env,check=True)
        with conn('postgres') as c:
            dbs=c.execute("select datname from pg_database where datname like 'qa_browser_%'").fetchall()
        assert len(dbs)==1
        run('pg_dump','-Fc','-f',root/'sales.dump',dbs[0][0])
        run('createdb','recovered')
        run('pg_restore','--exit-on-error','-d','recovered',root/'sales.dump')
        def totals(db):
            with conn(db) as c:
                return [c.execute("select count(*),md5(string_agg(to_jsonb(t)::text,',' order by id)) from "+table+" t").fetchone()
                        for table in ('cash_shifts','orders','order_items','order_item_modifiers','products','categories','modifiers')]
        assert totals('recovered')==totals(dbs[0][0])
        print('Restored sales, shifts, lines, modifiers and catalog OK')
    finally:ctl('stop','-m','fast')
