"""Pruebas PostgreSQL locales en una base de prueba independiente."""
import os
import uuid
from .settings import *  # noqa: F403

if DATABASES['default']['HOST'] not in ('127.0.0.1', 'localhost', '::1'):
    raise RuntimeError('QA requiere PostgreSQL en loopback.')
DATABASES['default']['TEST'] = {'NAME': 'test_sanmartin_qa_' + uuid.uuid4().hex[:16]}
