from datetime import date, timedelta
from django.contrib.auth.models import AbstractUser
from django.db import models
from django.utils import timezone
from .currency import format_inr


class User(AbstractUser):
    ROLE_CHOICES = [
        ('admin', 'Admin'),
        ('trainer', 'Trainer'),
        ('member', 'Member'),
    ]
    role = models.CharField(max_length=16, choices=ROLE_CHOICES, default='member')
    phone = models.CharField(max_length=20, blank=True)


class MembershipPlan(models.Model):
    name = models.CharField(max_length=80, unique=True)
    duration_days = models.PositiveIntegerField()
    price = models.DecimalField(max_digits=10, decimal_places=2)
    benefits = models.TextField()
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = 'membership_plans'

    def __str__(self):
        return f"{self.name} ({format_inr(self.price)})"


class Trainer(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name='trainer_profile')
    specialization = models.CharField(max_length=150)
    experience_years = models.PositiveIntegerField(default=1)
    salary = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    bio = models.TextField(blank=True)

    class Meta:
        db_table = 'trainers'

    def __str__(self):
        return self.user.get_full_name() or self.user.username


class Member(models.Model):
    GENDER_CHOICES = [('Male', 'Male'), ('Female', 'Female'), ('Other', 'Other')]
    STATUS_CHOICES = [('Active', 'Active'), ('Expired', 'Expired'), ('Pending', 'Pending')]

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name='member_profile')
    member_code = models.CharField(max_length=20, unique=True)
    age = models.PositiveIntegerField(default=25)
    gender = models.CharField(max_length=10, choices=GENDER_CHOICES, default='Other')
    address = models.CharField(max_length=255, blank=True)
    joining_date = models.DateField(default=date.today)
    trainer = models.ForeignKey(Trainer, null=True, blank=True, on_delete=models.SET_NULL, related_name='members')
    plan = models.ForeignKey(MembershipPlan, null=True, blank=True, on_delete=models.SET_NULL)
    membership_start_date = models.DateField(null=True, blank=True)
    membership_end_date = models.DateField(null=True, blank=True)
    membership_status = models.CharField(max_length=16, choices=STATUS_CHOICES, default='Pending')

    class Meta:
        db_table = 'members'

    def assign_or_renew_plan(self, plan: MembershipPlan):
        today = date.today()
        base = self.membership_end_date if (
            self.membership_status == 'Active' and self.membership_end_date and self.membership_end_date >= today
        ) else today
        if self.membership_status != 'Active' or not self.membership_start_date:
            self.membership_start_date = today
        self.plan = plan
        self.membership_end_date = base + timedelta(days=plan.duration_days)
        self.membership_status = 'Active'
        self.save()


class Payment(models.Model):
    METHOD_CHOICES = [('Cash', 'Cash'), ('UPI', 'UPI'), ('Card', 'Card')]
    STATUS_CHOICES = [('Pending', 'Pending'), ('Completed', 'Completed')]

    member = models.ForeignKey(Member, on_delete=models.CASCADE, related_name='payments')
    plan = models.ForeignKey(MembershipPlan, null=True, blank=True, on_delete=models.SET_NULL)
    amount = models.DecimalField(max_digits=10, decimal_places=2)
    payment_date = models.DateField(default=date.today)
    payment_method = models.CharField(max_length=10, choices=METHOD_CHOICES)
    transaction_id = models.CharField(max_length=120)
    status = models.CharField(max_length=16, choices=STATUS_CHOICES, default='Pending')
    confirmed_by = models.ForeignKey(User, null=True, blank=True, on_delete=models.SET_NULL)
    confirmed_at = models.DateTimeField(null=True, blank=True)
    receipt_number = models.CharField(max_length=50, unique=True)
    notes = models.CharField(max_length=255, blank=True)

    class Meta:
        db_table = 'payments'

    def confirm(self, admin_user: User):
        if self.status == 'Completed':
            return
        self.status = 'Completed'
        self.confirmed_by = admin_user
        self.confirmed_at = timezone.now()
        self.save()
        if self.plan:
            self.member.assign_or_renew_plan(self.plan)
        Notification.objects.create(
            user=self.member.user,
            title='Payment Confirmed',
            message=f'Payment of {format_inr(self.amount)} (Receipt {self.receipt_number}) is confirmed.',
            category='payment',
        )


class WorkoutPlan(models.Model):
    member = models.ForeignKey(Member, on_delete=models.CASCADE, related_name='workouts')
    trainer = models.ForeignKey(Trainer, on_delete=models.CASCADE, related_name='workouts')
    title = models.CharField(max_length=150)
    goal = models.CharField(max_length=200, blank=True)
    exercise_name = models.CharField(max_length=150)
    sets = models.PositiveIntegerField(default=3)
    repetitions = models.CharField(max_length=30, default='10-12')
    duration_minutes = models.PositiveIntegerField(default=30)
    rest_seconds = models.PositiveIntegerField(default=60)
    schedule_day = models.CharField(max_length=20, default='Monday')
    is_completed = models.BooleanField(default=False)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = 'workout_plans'


class DietPlan(models.Model):
    MEAL_CHOICES = [
        ('Breakfast', 'Breakfast'),
        ('Lunch', 'Lunch'),
        ('Dinner', 'Dinner'),
        ('Snacks', 'Snacks'),
    ]
    member = models.ForeignKey(Member, on_delete=models.CASCADE, related_name='diets')
    trainer = models.ForeignKey(Trainer, on_delete=models.CASCADE, related_name='diets')
    meal_category = models.CharField(max_length=16, choices=MEAL_CHOICES)
    meal_name = models.CharField(max_length=150)
    food_items = models.TextField()
    quantity = models.CharField(max_length=80)
    calories = models.PositiveIntegerField(default=0)
    protein_grams = models.DecimalField(max_digits=6, decimal_places=1, default=0)
    notes = models.CharField(max_length=255, blank=True)

    class Meta:
        db_table = 'diet_plans'


class Attendance(models.Model):
    member = models.ForeignKey(Member, on_delete=models.CASCADE, related_name='attendance_logs')
    date = models.DateField(default=date.today)
    check_in_time = models.TimeField()
    check_out_time = models.TimeField(null=True, blank=True)
    notes = models.CharField(max_length=255, blank=True)

    class Meta:
        db_table = 'attendance'
        unique_together = ('member', 'date')


class FitnessProgress(models.Model):
    member = models.ForeignKey(Member, on_delete=models.CASCADE, related_name='progress_records')
    recorded_date = models.DateField(default=date.today)
    weight_kg = models.DecimalField(max_digits=5, decimal_places=2)
    height_cm = models.DecimalField(max_digits=5, decimal_places=2)
    bmi = models.DecimalField(max_digits=4, decimal_places=1, editable=False)
    body_fat_pct = models.DecimalField(max_digits=4, decimal_places=1, null=True, blank=True)
    chest_cm = models.DecimalField(max_digits=5, decimal_places=1, null=True, blank=True)
    waist_cm = models.DecimalField(max_digits=5, decimal_places=1, null=True, blank=True)
    arm_cm = models.DecimalField(max_digits=5, decimal_places=1, null=True, blank=True)
    notes = models.CharField(max_length=255, blank=True)

    class Meta:
        db_table = 'fitness_progress'

    def save(self, *args, **kwargs):
        height_m = float(self.height_cm) / 100.0
        self.bmi = round(float(self.weight_kg) / (height_m * height_m), 1)
        super().save(*args, **kwargs)


class Notification(models.Model):
    CATEGORY_CHOICES = [
        ('membership', 'Membership'),
        ('payment', 'Payment'),
        ('workout', 'Workout'),
        ('diet', 'Diet'),
        ('general', 'General'),
    ]
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='notifications')
    title = models.CharField(max_length=150)
    message = models.TextField()
    category = models.CharField(max_length=20, choices=CATEGORY_CHOICES, default='general')
    is_read = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'notifications'
