"""Benchmark-only Elasticsearch projection and timing helpers."""
import base64
import json
import ssl
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


class Search:
    def __init__(self, config, scope):
        assert scope.startswith('matjari-bench-')
        self.scope = scope
        self.index = scope + '-v001'
        self.alias = scope + '-read'
        self.tls = ssl.create_default_context(cafile=str(config/'tls/ca.crt'))
        self.admin = 'Basic '+base64.b64encode(b'elastic:'+(config/'elastic-password').read_bytes()).decode()
        identity = self.request('/', auth=self.admin)
        assert (identity['cluster_name'],identity['version']['number'])==('matjari-search-local','9.6.0')
        created = self.request('/_security/api_key','POST',{'name':scope,'expiration':'4h',
          'role_descriptors':{'benchmark':{'indices':[{'names':[scope+'-*'],'privileges':['manage','read','write']}]}}},auth=self.admin)
        self.key = created['id']
        self.authorization = 'ApiKey '+created['encoded']

    def request(self, path, method='GET', body=None, auth=None):
        if not auth:
            assert path.startswith('/'+self.scope+'-'), path
            auth = self.authorization
        headers = {'Authorization':auth,'Content-Type':'application/json'}
        if isinstance(body,bytes):
            headers['Content-Type']='application/x-ndjson'
        elif body is not None:
            body = json.dumps(body).encode()
        try:
            with urlopen(Request('https://localhost:9200'+path,method=method,data=body,headers=headers),
                         context=self.tls,timeout=60) as res:
                return json.load(res)
        except HTTPError as error:
            raise RuntimeError(f'Elasticsearch HTTP status {error.code} for {method} {path}') from None

    def close(self):
        result = self.request('/_security/api_key','DELETE',{'ids':[self.key]},auth=self.admin)
        assert self.key in result['invalidated_api_keys']+result['previously_invalidated_api_keys']

    def create(self, mapping_file):
        mapping = json.loads(mapping_file.read_text())
        res = self.request('/'+self.index,'PUT',{**mapping,'aliases':{self.alias:{}}})
        assert res['acknowledged']

    def seed(self, db, *, high=False):
        base = """SELECT JSON_OBJECT('productId',CAST(p.id AS CHAR),'tenantId',CAST(p.tenant_id AS CHAR),
          'storeId',CAST(p.store_id AS CHAR),'categoryId',CAST(p.category_id AS CHAR),'price',CAST(p.price AS CHAR),
          'currency',p.currency,'priceMinor',CAST(p.price*100 AS UNSIGNED),'name',p.name,'description',p.description,
          'revision',LPAD(p.search_revision,20,'0'),'productSort',LPAD(p.id,20,'0'),
          'deleted',CAST('false' AS JSON),'createdAt',LEFT(DATE_FORMAT(p.created_at,'%Y-%m-%dT%H:%i:%s.%f'),23))
          FROM products p WHERE active=1"""
        if high:
            base += ' AND id>9007199254740991'
        start=time.perf_counter()
        after='0'
        count=0
        while True:
            docs=[json.loads(line) for line in db.query(base+f' AND id>{after} ORDER BY id LIMIT 500').splitlines()]
            if not docs:
                break
            data=[]
            for doc in docs:
                doc['createdAt']+='Z'
                data.append(json.dumps({'index':{'_id':':'.join(doc[k] for k in ('tenantId','storeId','productId'))}}))
                data.append(json.dumps(doc,ensure_ascii=False))
            bulk=self.request('/'+self.index+'/_bulk','POST', ('\n'.join(data)+'\n').encode())
            assert not bulk['errors'] and len(bulk['items'])==len(docs), 'bulk failed'
            after=docs[-1]['productId']
            count+=len(docs)
        self.request('/'+self.index+'/_refresh','POST')
        elapsed=time.perf_counter()-start
        assert self.request('/'+self.alias+'/_count')['count']==count
        return {'rows':count,'secondsIncludingRefresh':elapsed,'docsPerSecond':count/elapsed}

    def matching(self,q,store=1,size=20,query=None):
        term={'query':q,'fields':['name^4','name.ar^3','name.en^3','description','description.ar','description.en'],
              'operator':'and'}
        return self.request('/'+self.alias+'/_search','POST',{'size':size,
          'sort':[{'_score':'desc'},{'productSort':'asc'}],
          'query':query or {'bool':{'filter':[{'term':{'tenantId':str((store-1)//5+1)}},{'term':{'storeId':str(store)}}],
          'should':[{'multi_match':term},
                    {'multi_match':{'query':q,'fields':['name^5','description'],'type':'phrase','boost':3}}],
          'minimum_should_match':1}}})
