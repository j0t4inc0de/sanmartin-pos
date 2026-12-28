"""Entorno efímero de QA. SQLite o PostgreSQL temporal en loopback."""
import os
from pathlib import Path
from .settings import *  # noqa: F403

DEBUG = True
ALLOWED_HOSTS = ['127.0.0.1', 'localhost']
CSRF_TRUSTED_ORIGINS = ['http://127.0.0.1:4183', 'http://localhost:4183']
SESSION_COOKIE_SECURE = False
CSRF_COOKIE_SECURE = False
SECURE_SSL_REDIRECT = False
if os.environ.get('SANMARTIN_QA_EPHEMERAL_PG') == '1':
    config = DATABASES['default']
    if (config['HOST'] != '127.0.0.1' or config['USER'] != 'qa_browser'
            or config['NAME'] != 'qa_browser_' + Path(os.environ['SANMARTIN_QA_DB']).parent.name
            or int(config['PORT']) < 1024):
        raise RuntimeError('Se requiere un clúster efímero de QA.')
    DEBUG = False
else:
    DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': os.environ['SANMARTIN_QA_DB']}}
MEDIA_ROOT = Path(os.environ['SANMARTIN_QA_DB']).parent / 'media'
