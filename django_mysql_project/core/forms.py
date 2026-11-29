from django import forms
from django.contrib.auth.forms import UserCreationForm
from .models import User, Member, Trainer, MembershipPlan, Payment, WorkoutPlan, DietPlan, FitnessProgress


class MemberRegistrationForm(UserCreationForm):
    first_name = forms.CharField(max_length=150, required=True)
    last_name = forms.CharField(max_length=150, required=True)
    email = forms.EmailField(required=True)
    phone = forms.CharField(max_length=20, required=True)
    age = forms.IntegerField(min_value=14, max_value=100, initial=25)
    gender = forms.ChoiceField(choices=Member.GENDER_CHOICES)
    address = forms.CharField(max_length=255, required=False)

    class Meta:
        model = User
        fields = ('username', 'first_name', 'last_name', 'email', 'phone')


class MemberForm(forms.ModelForm):
    class Meta:
        model = Member
        fields = ('age', 'gender', 'address', 'joining_date', 'trainer', 'plan', 'membership_status')


class TrainerForm(forms.ModelForm):
    class Meta:
        model = Trainer
        fields = ('specialization', 'experience_years', 'salary', 'bio')


class MembershipPlanForm(forms.ModelForm):
    class Meta:
        model = MembershipPlan
        fields = ('name', 'duration_days', 'price', 'benefits', 'is_active')


class PaymentForm(forms.ModelForm):
    class Meta:
        model = Payment
        fields = ('member', 'plan', 'amount', 'payment_date', 'payment_method', 'transaction_id', 'notes')


class WorkoutPlanForm(forms.ModelForm):
    class Meta:
        model = WorkoutPlan
        fields = ('member', 'title', 'goal', 'exercise_name', 'sets', 'repetitions', 'duration_minutes', 'rest_seconds', 'schedule_day')


class DietPlanForm(forms.ModelForm):
    class Meta:
        model = DietPlan
        fields = ('member', 'meal_category', 'meal_name', 'food_items', 'quantity', 'calories', 'protein_grams', 'notes')


class FitnessProgressForm(forms.ModelForm):
    class Meta:
        model = FitnessProgress
        fields = ('recorded_date', 'weight_kg', 'height_cm', 'body_fat_pct', 'chest_cm', 'waist_cm', 'arm_cm', 'notes')
