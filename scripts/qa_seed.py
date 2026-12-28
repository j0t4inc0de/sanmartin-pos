"""Datos sintéticos exclusivamente para config.qa_local_settings."""
import os
from django.conf import settings
from django.contrib.auth import get_user_model
from apps.catalog.models import Category, Product, Modifier

if os.environ.get('DJANGO_SETTINGS_MODULE') != 'config.qa_local_settings':
    raise RuntimeError('Solo se permite el entorno QA aislado.')
user, _ = get_user_model().objects.get_or_create(username='qa_caja', defaults={'is_staff': True, 'is_superuser': True})
user.set_password('Qa-local-2026!')
user.save()
category, _ = Category.objects.get_or_create(slug='sandwiches', defaults={'name': 'Sándwiches'})
Product.objects.get_or_create(slug='churrasco-qa', defaults={'category': category, 'name': 'Churrasco QA', 'price': 5000, 'description': 'Proteína a elección', 'ingredients': ['Pan', 'Tomate']})
Modifier.objects.get_or_create(name='Extra queso QA', defaults={'price': 500})
print('Datos sintéticos QA preparados.')
