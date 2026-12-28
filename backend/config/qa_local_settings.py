"""Entorno efímero de QA. Nunca utiliza PostgreSQL ni datos de producción."""
import os
from pathlib import Path
from .settings import *  # noqa: F403

DEBUG = True
ALLOWED_HOSTS = ['127.0.0.1', 'localhost']
CSRF_TRUSTED_ORIGINS = ['http://127.0.0.1:4183', 'http://localhost:4183']
SESSION_COOKIE_SECURE = False
CSRF_COOKIE_SECURE = False
SECURE_SSL_REDIRECT = False
DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': os.environ['SANMARTIN_QA_DB']}}
MEDIA_ROOT = Path(os.environ['SANMARTIN_QA_DB']).parent / 'media'
