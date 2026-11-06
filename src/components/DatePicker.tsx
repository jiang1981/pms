import DateRangePicker from './DateRangePicker';

interface DatePickerProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  placeholder?: string;
}

/**
 * 单日期选择器：直接复用 DateRangePicker 的日历面板、年月切换、portal 定位与键盘行为，
 * 选中即提交并关闭，输出 YYYY-MM-DD。
 */
export default function DatePicker({
  value,
  onChange,
  disabled,
  className,
  ariaLabel = '选择日期',
  placeholder = '选择日期'
}: DatePickerProps) {
  return (
    <DateRangePicker
      mode="single"
      startDate={value}
      endDate=""
      onChange={(next) => {
        if (next !== value) onChange(next);
      }}
      disabled={disabled}
      className={className}
      ariaLabel={ariaLabel}
      placeholder={placeholder}
    />
  );
}
