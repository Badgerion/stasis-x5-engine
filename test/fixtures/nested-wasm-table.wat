(module
  (type (func (param i32) (result i32)))
  (func $plus (export "plus") (type 0) local.get 0 i32.const 1 i32.add)
  (func $minus (export "minus") (type 0) local.get 0 i32.const 1 i32.sub)
  (table (export "refs") 2 4 funcref)
  (elem (i32.const 0) $plus)
)
