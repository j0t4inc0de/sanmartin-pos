from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("catalog", "0004_product_is_deleted")]
    operations = [
        migrations.AddField(model_name=model, name="client_uuid", field=models.UUIDField(blank=True, editable=False, null=True, unique=True))
        for model in ("category", "product", "modifier")
    ]
